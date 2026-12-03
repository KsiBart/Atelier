// The screens of offline mode: the "On this iPhone" row under Servers, the Image form when this phone generates, and the
// results made here (tiles, details). Video stays on the Mac.

import SwiftUI

struct LocalForm {
    /// About 0.25 MP: iOS gives Atelier about 6 GB on a 12 GB iPhone, and the model's weights take 4.6 GB of it.
    static let shapes: [(String, Int, Int)] = [("1:1", 512, 512), ("4:3", 592, 448), ("3:4", 448, 592), ("16:9", 688, 384), ("9:16", 384, 688)]
    var shape = "1:1"
    var count = 1
    var steps = 4
    var seed = ""
}

/// "iPhone" or "Mac" on a result: which engine made it.
struct EngineBadge: View {
    let onPhone: Bool
    var body: some View {
        Label(onPhone ? "iPhone" : "Mac", systemImage: onPhone ? "iphone" : "desktopcomputer")
            .font(.caption2.bold()).padding(.horizontal, 6).padding(.vertical, 3)
            .background(.black.opacity(0.55), in: .capsule).foregroundStyle(.white).padding(6)
    }
}

/// Where images are made: this iPhone or the connected Mac. First on the Servers screen, so the choice is never hidden.
struct GenerateOnSection: View {
    @Environment(Atelier.self) private var api
    @Environment(KleinModel.self) private var model
    @Environment(AppState.self) private var app

    var body: some View {
        Section {
            choice(title: api.macName ?? "Your Mac",
                   detail: api.server.map { "Every model, video, full size · \($0.url)" } ?? "Not connected yet: choose one below",
                   icon: "desktopcomputer", on: !app.onDevice && api.server != nil, enabled: api.server != nil) { app.onDevice = false }
            choice(title: "This iPhone",
                   detail: !DeviceMemory.canGenerate ? "Not available: this iPhone has too little memory for \(KleinModel.name)"
                       : model.isReady ? "\(KleinModel.name), images about 512 px, no Mac needed" : "Download the model below first (\(KleinModel.sizeText))",
                   icon: "iphone", on: app.onDevice, enabled: model.isReady && DeviceMemory.canGenerate) { app.onDevice = true }
        } header: {
            FieldLabel(title: "Generate on")
        }
        .listRowBackground(Theme.panel)
    }

    private func choice(title: String, detail: String, icon: String, on: Bool, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: icon).font(.title3).foregroundStyle(on ? Theme.accent : Theme.muted).frame(width: 28)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).foregroundStyle(enabled ? Theme.text : Theme.muted)
                    Text(detail).font(.caption).foregroundStyle(Theme.muted)
                }
                Spacer()
                Image(systemName: on ? "checkmark.circle.fill" : "circle").font(.title3).foregroundStyle(on ? Theme.accent : Theme.border)
            }
        }
        .disabled(!enabled)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// At the top of Image and Video: where this will be generated, switchable in one tap.
struct GenerateOnMenu: View {
    @Environment(Atelier.self) private var api
    @Environment(KleinModel.self) private var model
    @Environment(AppState.self) private var app

    var body: some View {
        Menu {
            if api.server != nil {
                Button { app.onDevice = false } label: { Label(api.macName ?? "Mac", systemImage: app.onDevice ? "desktopcomputer" : "checkmark") }
            }
            if model.isReady && DeviceMemory.canGenerate {
                Button { app.onDevice = true } label: { Label("This iPhone", systemImage: app.onDevice ? "checkmark" : "iphone") }
            }
            Button("Other Mac or model download…", systemImage: "ellipsis.circle") { app.screen = .servers }
        } label: {
            Label(app.onDevice ? "On this iPhone" : api.server == nil ? "Not connected" : "On \(api.macName ?? "Mac")",
                  systemImage: app.onDevice ? "iphone" : "desktopcomputer")
                .font(.subheadline.weight(.semibold)).padding(.horizontal, 12).padding(.vertical, 7)
                .foregroundStyle(api.server == nil && !app.onDevice ? Theme.err : Theme.text)
                .background(Theme.panel2, in: .capsule).overlay(Capsule().stroke(Theme.border))
        }
        .accessibilityLabel("Generate on")
    }
}

/// Under Servers: the on-device model: download (size first, Wi-Fi only by default), progress, delete, memory.
struct ModelSection: View {
    @Environment(Atelier.self) private var api
    @Environment(KleinModel.self) private var model
    @Environment(AppState.self) private var app
    @State private var confirmDelete = false

    var body: some View {
        @Bindable var model = model
        Section {
            switch model.state {
            case .ready:
                LabeledContent(KleinModel.name, value: "Downloaded · \(KleinModel.sizeText)")
                Button("Delete model (frees \(KleinModel.sizeText))", role: .destructive) { confirmDelete = true }
                    .foregroundStyle(Theme.err)
            case .downloading(let done):
                VStack(alignment: .leading, spacing: 8) {
                    Text("Downloading \(KleinModel.name)…").foregroundStyle(Theme.text)
                    GradientBar(value: done)
                    Text("\(Int(done * 100))% of \(KleinModel.sizeText). Keep Atelier open; the screen stays on until it finishes. If it stops, tap Download again: finished files are kept.").font(.caption).foregroundStyle(Theme.muted)
                }
                Button("Stop download", role: .destructive) { model.cancelDownload() }.foregroundStyle(Theme.err)
            case .absent, .failed:
                if DeviceMemory.canGenerate {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Generate images without the Mac").foregroundStyle(Theme.text)
                        Text("Downloads \(KleinModel.name) (\(KleinModel.sizeText)) to this iPhone. Images only, about 512 px; video still needs the Mac.")
                            .font(.caption).foregroundStyle(Theme.muted)
                    }
                    Toggle("Wi-Fi only", isOn: $model.wifiOnly).tint(Theme.accent)
                    Button("Download \(KleinModel.sizeText)") {
                        model.onReady = { [app, api] in if api.server == nil { app.onDevice = true } }
                        model.download()
                    }
                    if case .failed(let message) = model.state { Text(message).font(.footnote).foregroundStyle(Theme.err) }
                } else {
                    Text("This iPhone has too little memory to generate on its own: iOS allows Atelier \(DeviceMemory.gb(DeviceMemory.available)), \(KleinModel.name) needs about \(DeviceMemory.gb(KleinPipeline.need.values.max()! + 300_000_000)). Use your Mac instead.")
                        .font(.footnote).foregroundStyle(Theme.muted)
                }
            }
            Text("Memory: \(DeviceMemory.summary)").font(.caption).foregroundStyle(Theme.muted)
        } header: {
            FieldLabel(title: "Model on this iPhone")
        }
        .listRowBackground(Theme.panel)
        .confirmationDialog("Delete \(KleinModel.name) from this iPhone?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete model (\(KleinModel.sizeText))", role: .destructive) { app.onDevice = false; model.delete() }
        } message: {
            Text("Images you made here stay. You can download the model again later.")
        }
    }
}

/// The Image screen when this iPhone generates.
struct LocalImageScreen: View {
    @FocusState private var typing: Bool
    @Environment(AppState.self) private var app
    @Environment(LocalGallery.self) private var gallery

    var body: some View {
        @Bindable var app = app
        let run = app.localRun
        let size = LocalForm.shapes.first { $0.0 == app.local.shape } ?? LocalForm.shapes[0]
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                VStack(alignment: .leading, spacing: 12) {
                    PageHeader(title: "Image", subtitle: "\(KleinModel.name) on this iPhone. No Mac needed.")
                    GenerateOnMenu()
                }
                VStack(alignment: .leading, spacing: 8) {
                    PromptLabel(examples: Examples.bundled?.image ?? []) { app.useImage($0) }
                    WellField(placeholder: "A cinematic portrait of…", text: $app.image.prompt, lines: 4...12).focused($typing)
                }
                VStack(alignment: .leading, spacing: 8) {
                    FieldLabel(title: "Shape", value: "\(size.1)×\(size.2)")
                    Chips(options: LocalForm.shapes.map { ($0.0, $0.0) }, selection: $app.local.shape)
                }
                ValueSlider(title: "Images", value: $app.local.count.asDouble, range: 1...4)
                DisclosureGroup {
                    VStack(alignment: .leading, spacing: 16) {
                        ValueSlider(title: "Steps", value: $app.local.steps.asDouble, range: 1...8)
                        VStack(alignment: .leading, spacing: 8) {
                            FieldLabel(title: "Seed")
                            WellField(placeholder: "Random", text: $app.local.seed, numeric: true).focused($typing)
                        }
                    }
                    .padding(.top, 12)
                } label: {
                    Text("Advanced").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text)
                }
                .tint(Theme.muted)
                GradientButton(title: "Generate on iPhone", systemImage: "sparkles",
                               disabled: app.image.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || run.running) {
                    hideKeyboard()
                    run.start(prompt: app.image.prompt, width: size.1, height: size.2, count: app.local.count, steps: app.local.steps,
                              seed: UInt64(app.local.seed), gallery: gallery)
                }
                if run.running || run.error != nil || !run.made.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        if let error = run.error { Label(error, systemImage: "exclamationmark.triangle").font(.subheadline).foregroundStyle(Theme.err) }
                        if run.running {
                            HStack {
                                Text(run.stage).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text).lineLimit(1)
                                Spacer()
                                Text(run.progress.formatted(.percent.precision(.fractionLength(0)))).font(.footnote.monospacedDigit()).foregroundStyle(Theme.muted)
                            }
                            GradientBar(value: run.progress)
                        }
                        if !run.made.isEmpty {
                            ScrollView(.horizontal, showsIndicators: false) {
                                HStack(spacing: 8) {
                                    ForEach(run.made) { r in
                                        NavigationLink(value: r) { LocalTile(result: r).frame(width: 120, height: 120) }.buttonStyle(.plain)
                                    }
                                }
                            }
                        }
                        if run.running {
                            Button(run.made.isEmpty ? "Cancel" : "Stop and keep \(run.made.count)", role: .destructive) { run.cancel() }
                                .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.err)
                        }
                    }
                    .card()
                }
                Text("Uses a lot of power: the phone gets warm during long runs.").font(.caption).foregroundStyle(Theme.muted)
            }
            .padding(20)
            .frame(maxWidth: 760)
            .frame(maxWidth: .infinity)
        }
        .atelierPage()
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(for: LocalResult.self) { LocalDetailView(result: $0) }
        .keyboardDone($typing)
    }
}

/// A result made on this phone, as a gallery tile.
struct LocalTile: View {
    @Environment(LocalGallery.self) private var gallery
    let result: LocalResult
    var body: some View {
        Theme.panel2
            .overlay { if let image = UIImage(contentsOfFile: gallery.url(result).path) { Image(uiImage: image).resizable().scaledToFill() } }
            .aspectRatio(1, contentMode: .fill)
            .clipShape(.rect(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(Theme.border))
            .overlay(alignment: .bottomTrailing) { EngineBadge(onPhone: true) }
    }
}

struct LocalDetailView: View {
    @Environment(LocalGallery.self) private var gallery
    @Environment(\.dismiss) private var dismiss
    let result: LocalResult
    @State private var message: String?
    @State private var confirmDelete = false

    var body: some View {
        let file = gallery.url(result)
        List {
            Section {
                if let image = UIImage(contentsOfFile: file.path) { Image(uiImage: image).resizable().scaledToFit().frame(maxWidth: .infinity, maxHeight: 420) }
            }
            .listRowInsets(EdgeInsets()).listRowBackground(Theme.panel2)
            Section("Prompt") { Text(result.prompt).textSelection(.enabled) }.listRowBackground(Theme.panel)
            Section("Settings") {
                LabeledContent("Made on", value: "iPhone · \(KleinModel.name)")
                LabeledContent("Size", value: "\(result.width) × \(result.height)")
                LabeledContent("Seed", value: String(result.seed))
                LabeledContent("Steps", value: String(result.steps))
                LabeledContent("Took", value: "\(result.seconds) s")
                LabeledContent("Created", value: Date(timeIntervalSince1970: result.created).formatted(date: .abbreviated, time: .shortened))
            }
            .listRowBackground(Theme.panel)
            if let message { Section { Text(message).foregroundStyle(Theme.muted) }.listRowBackground(Theme.panel) }
        }
        .atelierPage()
        .foregroundStyle(Theme.text)
        .navigationTitle("Image")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .bottomBar) {
                Button("Save to Photos", systemImage: "square.and.arrow.down") { Task { message = await PhotoSaver.saveFile(file) } }
                ShareLink(item: file)
                Spacer()
                Button("Delete", systemImage: "trash", role: .destructive) { confirmDelete = true }
            }
        }
        .confirmationDialog("Delete this image from this iPhone?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive) { gallery.delete(result); dismiss() }
        }
    }
}

/// Shown instead of a screen that needs the Mac while this iPhone generates.
struct NeedsMacNotice: View {
    @Environment(AppState.self) private var app
    let title: String
    let text: String
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                PageHeader(title: title)
                VStack(alignment: .leading, spacing: 12) {
                    Text(text).foregroundStyle(Theme.text)
                    Text("Memory on this iPhone: \(DeviceMemory.summary)").font(.footnote).foregroundStyle(Theme.muted)
                    Button("Choose a Mac") { app.screen = .servers }.font(.subheadline.weight(.semibold)).foregroundStyle(Theme.accent)
                }
                .card()
            }
            .padding(20)
            .frame(maxWidth: 760)
            .frame(maxWidth: .infinity)
        }
        .atelierPage()
    }
}
