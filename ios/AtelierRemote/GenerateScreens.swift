// Image and Video: the same settings and layout as the Mac app, sent as a job to the connected Atelier.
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
                .font(.footnote).foregroundStyle(Theme.muted)
        }
    }
}

/// The Mac's progress bar: a thin track with the gradient fill.
struct GradientBar: View {
    let value: Double
    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(Theme.panel2)
                Capsule().fill(Theme.gradient).frame(width: max(6, geo.size.width * min(max(value, 0), 1)))
            }
        }
        .frame(height: 6)
        .animation(.easeOut(duration: 0.4), value: value)
    }
}

/// Progress of one job: stage, time left, percent, Cancel, and every result finished so far.
struct JobProgress: View {
    @Environment(Atelier.self) private var api
    let job: Job
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(job.state == "queued" ? "Waiting in queue" : (job.stage.isEmpty ? "Starting" : job.stage))
                    .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text).lineLimit(1)
                Spacer()
                Text([job.timeLeft, job.progress.formatted(.percent.precision(.fractionLength(0)))].compactMap { $0 }.joined(separator: " · "))
                    .font(.footnote.monospacedDigit()).foregroundStyle(Theme.muted)
            }
            GradientBar(value: job.progress)
            if job.kind == "image" && job.state == "running" { LivePreview(job: job) }
            if !job.outputs.isEmpty { LiveResults(job: job) }
            Button(job.outputs.isEmpty ? "Cancel" : "Stop and keep \(job.outputs.count)", role: .destructive) { Task { try? await api.cancel(job.id) } }
                .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.err)
        }
    }
}

/// The image being rendered, sharpening step by step (the Mac's live preview), scaled up to the image's shape.
struct LivePreview: View {
    @Environment(Atelier.self) private var api
    let job: Job
    @State private var frame: UIImage?

    var body: some View {
        let p = job.params
        let ratio = Double(p["width"]?.int ?? 1) / Double(max(p["height"]?.int ?? 1, 1))
        let total = p["count"]?.int ?? 1
        Group { // nothing to show until the first step (e.g. while the model loads)
            if let frame {
                Image(uiImage: frame).resizable().interpolation(.medium)
                    .aspectRatio(ratio, contentMode: .fit)
                    .transition(.opacity).id(frame) // fades in each new step
                    .overlay(alignment: .topLeading) {
                        Text(total > 1 ? "Live preview · image \(min(job.outputs.count + 1, total)) of \(total)" : "Live preview")
                            .font(.caption.bold()).padding(.horizontal, 8).padding(.vertical, 4)
                            .background(.black.opacity(0.55), in: .capsule).foregroundStyle(.white).padding(8)
                    }
                    .clipShape(.rect(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(Theme.border))
                    .frame(maxWidth: 520, maxHeight: 300, alignment: .leading) // Cancel stays on screen, even on the open Duo
            } else {
                Color.clear.frame(height: 0) // keeps the polling task alive (an empty Group never appears)
            }
        }
            .task(id: job.id) {
                while !Task.isCancelled {
                    if let data = await api.preview(job.id), let image = UIImage(data: data) {
                        withAnimation(.easeOut(duration: 0.25)) { frame = image }
                    }
                    try? await Task.sleep(for: .milliseconds(500))
                }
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
        if run.error != nil || run.job != nil {
            VStack(alignment: .leading, spacing: 10) {
                if let error = run.error {
                    Label(error, systemImage: "exclamationmark.triangle").font(.subheadline).foregroundStyle(Theme.err)
                }
                if let job = run.job {
                    if job.isActive {
                        JobProgress(job: job)
                    } else if job.hasResults {
                        if job.state == "cancelled" { Text("Stopped: kept \(job.outputs.count) finished").font(.footnote).foregroundStyle(Theme.muted) }
                        RunTile(job: job).frame(maxWidth: 240)
                    } else if job.state == "cancelled" {
                        Text("Cancelled").foregroundStyle(Theme.muted)
                    }
                }
            }
            .card()
        }
    }
}

/// "PROMPT" with the Examples menu on the right, like the Mac's prompt row. Picking one fills the form; the menu has no
/// selection of its own.
struct PromptLabel: View {
    let examples: [ExamplePrompt]
    let use: (ExamplePrompt) -> Void
    var body: some View {
        HStack {
            FieldLabel(title: "Prompt")
            if !examples.isEmpty {
                Menu {
                    ForEach(examples, id: \.self) { e in Button(e.label) { use(e) } }
                } label: {
                    Label("Examples", systemImage: "text.badge.star").font(.caption.weight(.semibold)).foregroundStyle(Theme.accent)
                }
            }
        }
    }
}

/// Under a greyed-out Generate when no Mac is chosen: why, and where to fix it.
struct NotConnectedHint: View {
    @Environment(AppState.self) private var app
    var body: some View {
        Button { app.screen = .servers } label: {
            Label("Not connected: choose your Mac, or This iPhone, under Servers.", systemImage: "exclamationmark.circle")
                .font(.footnote.weight(.semibold)).foregroundStyle(Theme.accent)
        }
        .buttonStyle(.plain)
    }
}

/// A text field in the Mac app's input style.
struct WellField: View {
    let placeholder: String
    @Binding var text: String
    var lines: ClosedRange<Int> = 1...1
    var numeric = false
    var body: some View {
        TextField(placeholder, text: $text, axis: lines.upperBound > 1 ? .vertical : .horizontal)
            .lineLimit(lines)
            .keyboardType(numeric ? .numberPad : .default)
            .foregroundStyle(Theme.text)
            .well()
    }
}

struct ImageScreen: View {
    @FocusState private var typing: Bool
    @Environment(Atelier.self) private var api
    @Environment(AppState.self) private var app
    @State private var run = Run()

    var body: some View {
        @Bindable var app = app
        let models = api.models.filter { $0.kind == "image" && $0.installed }
        let size = ImageForm.shapes.first { $0.0 == app.image.shape } ?? ImageForm.shapes[0]
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                VStack(alignment: .leading, spacing: 12) {
                    PageHeader(title: "Image", subtitle: models.first { $0.id == app.image.model }?.description ?? "Text to image")
                    GenerateOnMenu()
                }
                if models.count > 1 {
                    VStack(alignment: .leading, spacing: 8) {
                        FieldLabel(title: "Model")
                        Chips(options: models.map { ($0.name, $0.id) }, selection: $app.image.model)
                    }
                    .onChange(of: app.image.model) { _, id in
                        if let steps = models.first(where: { $0.id == id })?.defaults["steps"]?.int { app.image.steps = steps }
                    }
                }
                VStack(alignment: .leading, spacing: 8) {
                    PromptLabel(examples: api.examples?.image ?? []) { app.useImage($0) }
                    WellField(placeholder: "A cinematic portrait of…", text: $app.image.prompt, lines: 4...12).focused($typing)
                }
                VStack(alignment: .leading, spacing: 8) {
                    FieldLabel(title: "Shape", value: "\(size.1)×\(size.2)")
                    Chips(options: ImageForm.shapes.map { ($0.0, $0.0) }, selection: $app.image.shape)
                }
                ValueSlider(title: "Images", value: $app.image.count.asDouble, range: 1...8)
                DisclosureGroup {
                    VStack(alignment: .leading, spacing: 16) {
                        VStack(alignment: .leading, spacing: 8) {
                            FieldLabel(title: "Negative prompt")
                            WellField(placeholder: "Things to avoid (optional)", text: $app.image.negative).focused($typing)
                        }
                        ValueSlider(title: "Steps", value: $app.image.steps.asDouble, range: 4...80)
                        ValueSlider(title: "Guidance", value: $app.image.guidance, range: 1...8, step: 0.5) { $0 == 1 ? "off" : $0.formatted() }
                        VStack(alignment: .leading, spacing: 8) {
                            FieldLabel(title: "Seed")
                            WellField(placeholder: "Random", text: $app.image.seed, numeric: true).focused($typing)
                        }
                    }
                    .padding(.top, 12)
                } label: {
                    Text("Advanced").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text)
                }
                .tint(Theme.muted)
                VStack(spacing: 10) {
                    GradientButton(title: api.jobs.contains(where: \.isActive) ? "Add to queue" : "Generate", systemImage: "sparkles",
                                   disabled: app.image.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || api.server == nil, action: generate)
                    QueueLine(kind: "image")
                    if api.server == nil { NotConnectedHint() }
                }
                RunView(run: run)
            }
            .padding(20)
            .frame(maxWidth: 760)
            .frame(maxWidth: .infinity)
        }
        .atelierPage()
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(for: GalleryItem.self) { DetailView(item: $0) }
        .keyboardDone($typing)
    }

    private func generate() {
        hideKeyboard()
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
    @FocusState private var typing: Bool
    @Environment(Atelier.self) private var api
    @Environment(AppState.self) private var app
    @State private var run = Run()
    @State private var pick: PhotosPickerItem?
    @State private var startImage: UIImage?
    @State private var samples: [Sample] = []
    @State private var sample: Sample?

    var body: some View {
        @Bindable var app = app
        let size = VideoForm.shapes.first { $0.0 == app.video.shape } ?? VideoForm.shapes[0]
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                VStack(alignment: .leading, spacing: 12) {
                    PageHeader(title: "Video", subtitle: "Realistic short clips with sound, from text or a start image.")
                    GenerateOnMenu()
                }
                VStack(alignment: .leading, spacing: 8) {
                    PromptLabel(examples: api.examples?.video ?? []) { app.useVideo($0) }
                    WellField(placeholder: "Describe the scene, the motion and the camera. Mention sounds and speech too.", text: $app.video.prompt, lines: 4...12).focused($typing)
                }
                VStack(alignment: .leading, spacing: 10) {
                    FieldLabel(title: "Start image (optional)")
                    startImageWell
                    if !samples.isEmpty {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 8) {
                                ForEach(samples) { s in
                                    Button { sample = sample == s ? nil : s; if sample != nil { startImage = nil; pick = nil } } label: {
                                        AsyncImage(url: api.sampleURL(s)) { $0.resizable().scaledToFill() } placeholder: { Theme.panel2 }
                                            .frame(width: 64, height: 64).clipShape(.rect(cornerRadius: 10))
                                            .overlay(RoundedRectangle(cornerRadius: 10).stroke(sample == s ? Theme.accent : Theme.border, lineWidth: sample == s ? 2.5 : 1))
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel(s.label)
                                }
                            }
                        }
                        Text(sample.map { "Example: \($0.label)" } ?? "Or start from an example").font(.caption).foregroundStyle(Theme.muted)
                    }
                }
                VStack(alignment: .leading, spacing: 8) {
                    FieldLabel(title: "Shape", value: "\(size.1)×\(size.2)")
                    Chips(options: VideoForm.shapes.map { ($0.0, $0.0) }, selection: $app.video.shape)
                }
                ValueSlider(title: "Length", value: $app.video.seconds.asDouble, range: 2...10) { "\(Int($0)) s" }
                VStack(alignment: .leading, spacing: 8) {
                    FieldLabel(title: "Mode", value: app.video.fast ? "one pass at full size" : "draft, upscale, refine")
                    Chips(options: [("Quality", false), ("Fast", true)], selection: $app.video.fast)
                }
                DisclosureGroup {
                    VStack(alignment: .leading, spacing: 16) {
                        VStack(alignment: .leading, spacing: 8) {
                            FieldLabel(title: "Negative prompt")
                            WellField(placeholder: "Things to avoid (optional)", text: $app.video.negative).focused($typing)
                        }
                        VStack(alignment: .leading, spacing: 8) {
                            FieldLabel(title: "Seed")
                            WellField(placeholder: "Random", text: $app.video.seed, numeric: true).focused($typing)
                        }
                    }
                    .padding(.top, 12)
                } label: {
                    Text("Advanced").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text)
                }
                .tint(Theme.muted)
                VStack(spacing: 10) {
                    GradientButton(title: api.jobs.contains(where: \.isActive) ? "Add to queue" : "Generate video", systemImage: "film",
                                   disabled: app.video.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || api.server == nil, action: generate)
                    QueueLine(kind: "video")
                    if api.server == nil { NotConnectedHint() }
                }
                RunView(run: run)
            }
            .padding(20)
            .frame(maxWidth: 760)
            .frame(maxWidth: .infinity)
        }
        .atelierPage()
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(for: GalleryItem.self) { DetailView(item: $0) }
        .keyboardDone($typing)
        .task(id: api.server?.url) { samples = await api.samples(for: "start") }
        .onChange(of: pick) { _, item in
            Task {
                startImage = (try? await item?.loadTransferable(type: Data.self)).flatMap { UIImage(data: $0) }
                if startImage != nil { sample = nil }
            }
        }
    }

    /// The Mac's dashed drop zone: pick a photo, or show the one picked.
    private var startImageWell: some View {
        PhotosPicker(selection: $pick, matching: .images) {
            Group {
                if let startImage {
                    Image(uiImage: startImage).resizable().scaledToFill().frame(height: 160).clipped()
                        .overlay(alignment: .topTrailing) {
                            Button { self.startImage = nil; pick = nil } label: {
                                Image(systemName: "xmark").font(.caption.bold()).padding(8).background(.black.opacity(0.6), in: .circle).foregroundStyle(.white)
                            }
                            .padding(8)
                        }
                } else {
                    VStack(spacing: 4) {
                        Image(systemName: "photo.on.rectangle").font(.title2).foregroundStyle(Theme.accent)
                        Text("Animate a photo").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text)
                        Text("Choose from your Photos").font(.caption).foregroundStyle(Theme.muted)
                    }
                    .frame(maxWidth: .infinity, minHeight: 120)
                }
            }
            .clipShape(.rect(cornerRadius: Theme.radius))
            .overlay(RoundedRectangle(cornerRadius: Theme.radius).strokeBorder(Theme.border, style: StrokeStyle(lineWidth: 1.5, dash: startImage == nil ? [6, 5] : [])))
        }
        .buttonStyle(.plain)
    }

    private func generate() {
        hideKeyboard()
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
