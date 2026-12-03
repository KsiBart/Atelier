// Image and Video: the same settings as the Mac app, sent as a job to the connected Atelier.
// Jobs queue on the Mac (one at a time by default), so Generate always works; finished images show as they arrive.

import PhotosUI
import SwiftUI

/// Follows the job this screen started last and shows its progress, its images as they arrive, then the run.
@MainActor @Observable
final class Run {
    var job: Job?
    var error: String?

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

/// "1 running · 2 waiting" for this kind of job, from the Mac's queue.
struct QueueLine: View {
    @Environment(Atelier.self) private var api
    let kind: String
    var body: some View {
        let running = api.jobs.filter { $0.kind == kind && $0.state == "running" }.count
        let waiting = api.jobs.filter { $0.kind == kind && $0.state == "queued" }.count
        if running + waiting > 0 {
            Label([running > 0 ? "\(running) running" : nil, waiting > 0 ? "\(waiting) waiting" : nil].compactMap { $0 }.joined(separator: " · "),
                  systemImage: "list.bullet.rectangle")
                .font(.footnote).foregroundStyle(.secondary)
        }
    }
}

/// Progress of one job: stage, percent, time left, Cancel, and every result finished so far.
struct JobProgress: View {
    @Environment(Atelier.self) private var api
    let job: Job
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(job.state == "queued" ? "Waiting in queue" : (job.stage.isEmpty ? "Starting" : job.stage)).lineLimit(1)
                Spacer()
                if let left = job.timeLeft { Text(left).foregroundStyle(.secondary) }
                Text(job.progress, format: .percent.precision(.fractionLength(0))).monospacedDigit().foregroundStyle(.secondary)
            }
            ProgressView(value: job.progress)
            if !job.outputs.isEmpty { LiveResults(job: job) }
            Button("Cancel", role: .destructive) { Task { try? await api.cancel(job.id) } }
                .help(job.outputs.isEmpty ? "Stop the job" : "Stop now and keep the finished images")
        }
    }
}

/// The images of a run that are already done, while the rest render.
struct LiveResults: View {
    let job: Job
    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(job.outputs.indices, id: \.self) { i in
                    NavigationLink(value: GalleryItem(job: job, index: i)) {
                        Thumbnail(item: GalleryItem(job: job, index: i)).frame(width: 120, height: 120)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }
}

struct RunView: View {
    let run: Run

    var body: some View {
        if let error = run.error {
            Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
        }
        if let job = run.job {
            if job.isActive {
                JobProgress(job: job)
            } else if job.hasResults {
                if job.state == "cancelled" { Text("Cancelled: kept \(job.outputs.count) finished").font(.footnote).foregroundStyle(.secondary) }
                RunTile(job: job).frame(maxWidth: 220)
            } else if job.state == "cancelled" {
                Text("Cancelled").foregroundStyle(.secondary)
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
                    Label(api.jobs.contains(where: \.isActive) ? "Add to queue" : "Generate", systemImage: "sparkles").frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .disabled(app.image.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || api.server == nil)
                QueueLine(kind: "image")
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
    @State private var samples: [Sample] = []
    @State private var sample: Sample?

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
                if !samples.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(samples) { s in
                                Button { sample = sample == s ? nil : s; if sample != nil { startImage = nil; pick = nil } } label: {
                                    AsyncImage(url: api.sampleURL(s)) { $0.resizable().scaledToFill() } placeholder: { Color.secondary.opacity(0.15) }
                                        .frame(width: 72, height: 72).clipShape(.rect(cornerRadius: 8))
                                        .overlay(RoundedRectangle(cornerRadius: 8).stroke(sample == s ? Color.accentColor : .clear, lineWidth: 3))
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel(s.label)
                            }
                        }
                    }
                    if let sample { Text("Example: \(sample.label)").font(.footnote).foregroundStyle(.secondary) }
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
                    Label(api.jobs.contains(where: \.isActive) ? "Add to queue" : "Generate video", systemImage: "film").frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .disabled(app.video.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || api.server == nil)
                QueueLine(kind: "video")
                RunView(run: run)
            }
        }
        .navigationTitle("Video")
        .navigationDestination(for: GalleryItem.self) { DetailView(item: $0) }
        .scrollDismissesKeyboard(.interactively)
        .task(id: api.server?.url) { samples = await api.samples(for: "start") }
        .onChange(of: pick) { _, item in
            Task {
                startImage = (try? await item?.loadTransferable(type: Data.self)).flatMap { UIImage(data: $0) }
                if startImage != nil { sample = nil }
            }
        }
    }

    private func generate() {
        let f = app.video
        let size = VideoForm.shapes.first { $0.0 == f.shape } ?? VideoForm.shapes[0]
        let photo = startImage?.jpegData(compressionQuality: 0.92)
        let example = sample
        run.start(api, kind: "video", model: f.model, params: [
            "prompt": .string(f.prompt), "negative_prompt": .string(f.negative),
            "width": .number(Double(size.1)), "height": .number(Double(size.2)),
            "fps": .number(24), "frames": .number(Double(f.seconds * 24 + 1)), "fast": .bool(f.fast),
            "seed": Int(f.seed).map { .number(Double($0)) } ?? .null,
        ], before: {
            if let example { return ["image": .string(try await api.useSample(example))] }
            if let photo { return ["image": .string(try await api.upload(photo, name: "start.jpg"))] }
            return [:]
        })
    }
}
