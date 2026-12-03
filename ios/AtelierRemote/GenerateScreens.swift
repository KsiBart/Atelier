// Image and Video: the same settings as the Mac app, sent as a job to the connected Atelier.

import PhotosUI
import SwiftUI

/// Runs one job and shows its progress, then its results.
@MainActor @Observable
final class Run {
    var job: Job?
    var error: String?
    var busy: Bool { job?.isActive ?? false }

    func start(_ api: Atelier, kind: String, model: String, params: [String: JSONValue], before: (() async throws -> [String: JSONValue])? = nil) {
        error = nil
        Task {
            do {
                var params = params
                if let before { params.merge(try await before()) { $1 } }
                let submitted = try await api.submit(kind: kind, model: model, params: params)
                job = submitted
                let done = try await api.follow(submitted.id) { self.job = $0 }
                if done.state == "error" { error = done.error ?? "The job failed." }
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

struct RunView: View {
    @Environment(Atelier.self) private var api
    let run: Run

    var body: some View {
        if let error = run.error {
            Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
        }
        if let job = run.job {
            if job.isActive {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text(job.state == "queued" ? "Waiting in queue" : (job.stage.isEmpty ? "Starting" : job.stage))
                        Spacer()
                        Text(job.progress, format: .percent.precision(.fractionLength(0))).monospacedDigit().foregroundStyle(.secondary)
                    }
                    ProgressView(value: job.progress)
                    Button("Cancel", role: .destructive) { Task { try? await api.cancel(job.id) } }
                }
            } else if job.state == "done" {
                ResultGrid(job: job)
            } else if job.state == "cancelled" {
                Text("Cancelled").foregroundStyle(.secondary)
            }
        }
    }
}

/// A finished job's outputs, each opening its detail view.
struct ResultGrid: View {
    let job: Job
    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 140), spacing: 8)], spacing: 8) {
            ForEach(job.outputs.indices, id: \.self) { i in
                NavigationLink(value: GalleryItem(job: job, index: i)) {
                    Thumbnail(item: GalleryItem(job: job, index: i)).aspectRatio(1, contentMode: .fit)
                }
                .buttonStyle(.plain)
            }
        }
    }
}

struct ImageScreen: View {
    @Environment(Atelier.self) private var api
    @Environment(AppState.self) private var app
    @State private var run = Run()

    var body: some View {
        @Bindable var app = app
        let models = api.models.filter { $0.kind == "image" && $0.installed }
        Form {
            if models.count > 1 {
                Picker("Model", selection: $app.image.model) {
                    ForEach(models) { Text($0.name).tag($0.id) }
                }
                .onChange(of: app.image.model) { _, id in
                    if let steps = models.first(where: { $0.id == id })?.defaults["steps"]?.int { app.image.steps = steps }
                }
            }
            Section("Prompt") {
                TextField("A cinematic portrait of…", text: $app.image.prompt, axis: .vertical).lineLimit(3...12)
            }
            Section("Shape") {
                Picker("Shape", selection: $app.image.shape) {
                    ForEach(ImageForm.shapes, id: \.0) { Text($0.0).tag($0.0) }
                }
                .pickerStyle(.segmented)
                Stepper("Images: \(app.image.count)", value: $app.image.count, in: 1...8)
            }
            Section {
                DisclosureGroup("Advanced") {
                    TextField("Things to avoid", text: $app.image.negative)
                    Stepper("Steps: \(app.image.steps)", value: $app.image.steps, in: 4...80)
                    VStack(alignment: .leading) {
                        Text("Guidance: \(app.image.guidance == 1 ? "off" : app.image.guidance.formatted())")
                        Slider(value: $app.image.guidance, in: 1...8, step: 0.5)
                    }
                    TextField("Seed (random)", text: $app.image.seed).keyboardType(.numberPad)
                }
            }
            Section {
                Button(action: generate) {
                    Label("Generate", systemImage: "sparkles").frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .disabled(app.image.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || run.busy || api.server == nil)
                RunView(run: run)
            }
        }
        .navigationTitle("Image")
        .navigationDestination(for: GalleryItem.self) { DetailView(item: $0) }
        .scrollDismissesKeyboard(.interactively)
    }

    private func generate() {
        let f = app.image
        let size = ImageForm.shapes.first { $0.0 == f.shape } ?? ImageForm.shapes[0]
        run.start(api, kind: "image", model: f.model, params: [
            "prompt": .string(f.prompt), "negative_prompt": .string(f.negative),
            "width": .number(Double(size.1)), "height": .number(Double(size.2)),
            "count": .number(Double(f.count)), "steps": .number(Double(f.steps)), "guidance": .number(f.guidance),
            "seed": Int(f.seed).map { .number(Double($0)) } ?? .null,
        ])
    }
}

struct VideoScreen: View {
    @Environment(Atelier.self) private var api
    @Environment(AppState.self) private var app
    @State private var run = Run()
    @State private var pick: PhotosPickerItem?
    @State private var startImage: UIImage?

    var body: some View {
        @Bindable var app = app
        Form {
            Section("Prompt") {
                TextField("Describe the scene, the motion and the camera. Mention sounds and speech too.", text: $app.video.prompt, axis: .vertical)
                    .lineLimit(3...12)
            }
            Section("Start image (optional)") {
                PhotosPicker(selection: $pick, matching: .images) {
                    Label(startImage == nil ? "Animate a photo" : "Change photo", systemImage: "photo.on.rectangle")
                }
                if let startImage {
                    Image(uiImage: startImage).resizable().scaledToFit().frame(maxHeight: 160).clipShape(.rect(cornerRadius: 10))
                    Button("Remove photo", role: .destructive) { self.startImage = nil; pick = nil }
                }
            }
            Section("Shape and length") {
                Picker("Shape", selection: $app.video.shape) {
                    ForEach(VideoForm.shapes, id: \.0) { Text($0.0).tag($0.0) }
                }
                .pickerStyle(.segmented)
                Stepper("Length: \(app.video.seconds) s", value: $app.video.seconds, in: 2...10)
                Picker("Mode", selection: $app.video.fast) {
                    Text("Quality").tag(false)
                    Text("Fast").tag(true)
                }
                .pickerStyle(.segmented)
            }
            Section {
                DisclosureGroup("Advanced") {
                    TextField("Things to avoid", text: $app.video.negative)
                    TextField("Seed (random)", text: $app.video.seed).keyboardType(.numberPad)
                }
            }
            Section {
                Button(action: generate) {
                    Label("Generate video", systemImage: "film").frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .disabled(app.video.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || run.busy || api.server == nil)
                RunView(run: run)
            }
        }
        .navigationTitle("Video")
        .navigationDestination(for: GalleryItem.self) { DetailView(item: $0) }
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: pick) { _, item in
            Task { startImage = (try? await item?.loadTransferable(type: Data.self)).flatMap { UIImage(data: $0) } }
        }
    }

    private func generate() {
        let f = app.video
        let size = VideoForm.shapes.first { $0.0 == f.shape } ?? VideoForm.shapes[0]
        let photo = startImage?.jpegData(compressionQuality: 0.92)
        run.start(api, kind: "video", model: f.model, params: [
            "prompt": .string(f.prompt), "negative_prompt": .string(f.negative),
            "width": .number(Double(size.1)), "height": .number(Double(size.2)),
            "fps": .number(24), "frames": .number(Double(f.seconds * 24 + 1)), "fast": .bool(f.fast),
            "seed": Int(f.seed).map { .number(Double($0)) } ?? .null,
        ], before: photo.map { data in { ["image": .string(try await api.upload(data, name: "start.jpg"))] } })
    }
}
