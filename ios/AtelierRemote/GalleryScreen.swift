// Every result on the connected Atelier, one tile per run (a stack when a run made several images). Opening a run
// shows a carousel; save, share and delete act on the image on screen, the tile's menu on the whole run.

import AVKit
import Photos
import SwiftUI

/// One image or video of a run.
struct GalleryItem: Identifiable, Hashable {
    let job: Job
    let index: Int
    var id: String { "\(job.id)-\(index)" }
    var output: String { job.outputs[index] }
    var isVideo: Bool { GalleryItem.isVideo(output) }
    static func isVideo(_ output: String) -> Bool { ["mp4", "mov", "webm", "m4v"].contains((output as NSString).pathExtension.lowercased()) }
}

struct Thumbnail: View {
    @Environment(Atelier.self) private var api
    let item: GalleryItem
    @State private var frame: UIImage?

    var body: some View {
        Theme.panel2
            .overlay {
                if item.isVideo {
                    if let frame { Image(uiImage: frame).resizable().scaledToFill() }
                } else {
                    AsyncImage(url: api.mediaURL(item.output)) { image in image.resizable().scaledToFill() } placeholder: { ProgressView() }
                }
            }
            .overlay(alignment: .bottomLeading) {
                if item.isVideo {
                    Image(systemName: "play.fill").font(.caption).padding(6).background(.black.opacity(0.55), in: .circle).foregroundStyle(.white).padding(6)
                }
            }
            .clipShape(.rect(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(Theme.border))
            .task(id: item.id) {
                guard item.isVideo, frame == nil, let url = api.mediaURL(item.output) else { return }
                let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
                generator.appliesPreferredTrackTransform = true
                generator.maximumSize = CGSize(width: 400, height: 400)
                if let image = try? await generator.image(at: CMTime(seconds: 0.1, preferredTimescale: 600)).image { frame = UIImage(cgImage: image) }
            }
    }
}

/// A run as one tile: its first result, a count badge when it made several, and a menu for the whole run.
struct RunTile: View {
    @Environment(Atelier.self) private var api
    let job: Job
    @State private var confirmDelete = false
    @State private var saving = false

    var body: some View {
        NavigationLink(value: GalleryItem(job: job, index: 0)) {
            Thumbnail(item: GalleryItem(job: job, index: 0))
                .aspectRatio(1, contentMode: .fill)
                .overlay(alignment: .topTrailing) {
                    if job.outputs.count > 1 {
                        Label("\(job.outputs.count)", systemImage: "square.stack.fill")
                            .font(.caption.bold()).padding(.horizontal, 7).padding(.vertical, 4)
                            .background(.black.opacity(0.6), in: .capsule).foregroundStyle(.white).padding(6)
                            .accessibilityLabel("\(job.outputs.count) images")
                    }
                }
                .overlay(alignment: .bottomTrailing) { EngineBadge(onPhone: false) }
                .overlay { if saving { ProgressView().padding(10).background(.thinMaterial, in: .circle) } }
        }
        .buttonStyle(.plain)
        .contextMenu {
            Button(job.outputs.count > 1 ? "Save all \(job.outputs.count) to Photos" : "Save to Photos", systemImage: "square.and.arrow.down") {
                Task { saving = true; defer { saving = false }; _ = await PhotoSaver.save(job.outputs, api: api) }
            }
            Button(job.outputs.count > 1 ? "Delete run (\(job.outputs.count))" : "Delete", systemImage: "trash", role: .destructive) { confirmDelete = true }
        }
        .confirmationDialog("Delete \(job.outputs.count > 1 ? "all \(job.outputs.count) results of this run" : "this result") from the Mac?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete from Atelier and the Mac's disk", role: .destructive) { Task { try? await api.deleteRun(job) } }
        }
    }
}

/// Saving to Photos, for one result or a whole run.
enum PhotoSaver {
    /// Returns a message for the user.
    @MainActor
    static func save(_ outputs: [String], api: Atelier) async -> String {
        let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard status == .authorized || status == .limited else { return "Allow Atelier to add photos in Settings → Privacy → Photos." }
        var saved = 0
        for output in outputs {
            guard let file = try? await api.download(output) else { continue }
            let video = GalleryItem.isVideo(output)
            if (try? await PHPhotoLibrary.shared().performChanges {
                PHAssetCreationRequest.forAsset().addResource(with: video ? .video : .photo, fileURL: file, options: nil)
            }) != nil { saved += 1 }
        }
        return saved == outputs.count ? (saved > 1 ? "Saved \(saved) to Photos." : "Saved to Photos.") : "Saved \(saved) of \(outputs.count); the rest could not be downloaded."
    }
}

extension PhotoSaver {
    /// Save an image already on this phone.
    @MainActor
    static func saveFile(_ file: URL) async -> String {
        let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard status == .authorized || status == .limited else { return "Allow Atelier to add photos in Settings → Privacy → Photos." }
        let ok = (try? await PHPhotoLibrary.shared().performChanges {
            PHAssetCreationRequest.forAsset().addResource(with: .photo, fileURL: file, options: nil)
        }) != nil
        return ok ? "Saved to Photos." : "Could not save to Photos."
    }
}

struct GalleryScreen: View {
    @Environment(Atelier.self) private var api
    @Environment(AppState.self) private var app
    @Environment(LocalGallery.self) private var local
    @State private var filter = "all"
    @State private var error: String?

    private var localResults: [LocalResult] { filter == "video" ? [] : local.results }
    private var runs: [Job] { api.jobs.filter { $0.hasResults && (filter == "all" || $0.kind == filter) } }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                PageHeader(title: "Gallery")
                Chips(options: [("All", "all"), ("Images", "image"), ("Videos", "video")], selection: $filter)
                if let error { Text(error).font(.subheadline).foregroundStyle(Theme.err) }
                if runs.isEmpty && localResults.isEmpty && error == nil {
                    Text("Nothing here yet. Results from this Atelier and from this iPhone show up here.").foregroundStyle(Theme.muted).padding(.top, 40)
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 120), spacing: 8)], spacing: 8) {
                    ForEach(localResults) { r in NavigationLink(value: r) { LocalTile(result: r) }.buttonStyle(.plain) }
                    ForEach(runs) { RunTile(job: $0) }
                }
            }
            .padding(20)
        }
        .atelierPage()
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(for: GalleryItem.self) { DetailView(item: $0) }
        .navigationDestination(for: LocalResult.self) { LocalDetailView(result: $0) }
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        guard api.server != nil else { return } // only this iPhone's results
        do { try await api.refresh(); error = nil } catch { self.error = app.onDevice ? nil : error.localizedDescription }
    }
}

/// A run's results as a carousel. Save, share and delete act on the result on screen.
struct DetailView: View {
    @Environment(Atelier.self) private var api
    @Environment(AppState.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var job: Job
    @State private var current: Int
    @State private var files: [Int: URL] = [:]
    @State private var message: String?
    @State private var confirmDelete = false

    init(item: GalleryItem) {
        _job = State(initialValue: item.job)
        _current = State(initialValue: item.index)
    }

    private var item: GalleryItem { GalleryItem(job: job, index: min(current, job.outputs.count - 1)) }

    var body: some View {
        let p = job.params
        List {
            Section {
                TabView(selection: $current) {
                    ForEach(job.outputs.indices, id: \.self) { i in
                        media(GalleryItem(job: job, index: i)).tag(i)
                    }
                }
                .tabViewStyle(.page(indexDisplayMode: .never))
                .frame(minHeight: 280, idealHeight: 420)
                .overlay {
                    if job.outputs.count > 1 {
                        HStack {
                            arrow("chevron.left", to: current - 1)
                            Spacer()
                            arrow("chevron.right", to: current + 1)
                        }
                        .padding(.horizontal, 8)
                    }
                }
                .overlay(alignment: .bottom) {
                    if job.outputs.count > 1 {
                        Text("\(current + 1) / \(job.outputs.count)").font(.caption.monospacedDigit().bold())
                            .padding(.horizontal, 10).padding(.vertical, 4).background(.black.opacity(0.55), in: .capsule)
                            .foregroundStyle(.white).padding(8)
                    }
                }
                .listRowInsets(EdgeInsets())
                .listRowBackground(Theme.panel2)
            }
            if !job.prompt.isEmpty {
                Section("Prompt") { Text(job.prompt).textSelection(.enabled).listRowBackground(Theme.panel) }
            }
            Section("Settings") {
                LabeledContent("Made on", value: "Mac")
                LabeledContent("Model", value: api.models.first { $0.id == job.model }?.name ?? job.model)
                if let w = p["width"]?.int, let h = p["height"]?.int { LabeledContent("Size", value: "\(w) × \(h)") }
                if let seed = p["seed"]?.int { LabeledContent("Seed", value: String(seed)) }
                if let steps = p["steps"]?.int { LabeledContent("Steps", value: String(steps)) }
                if job.state == "cancelled" { LabeledContent("Run", value: "Cancelled after \(job.outputs.count)") }
                if let seconds = job.seconds { LabeledContent("Took", value: "\(seconds) s") }
                LabeledContent("Created", value: Date(timeIntervalSince1970: job.created).formatted(date: .abbreviated, time: .shortened))
            }
            .listRowBackground(Theme.panel)
            if let message { Section { Text(message).foregroundStyle(Theme.muted).listRowBackground(Theme.panel) } }
        }
        .atelierPage()
        .foregroundStyle(Theme.text)
        .navigationTitle(job.kind == "video" ? "Video" : "Image")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .bottomBar) {
                if job.kind == "image" || job.kind == "video" {
                    Button("Reuse", systemImage: "arrow.uturn.backward") { app.reuse(job) }
                }
                Spacer()
                Button("Save to Photos", systemImage: "square.and.arrow.down") {
                    Task { message = await PhotoSaver.save([item.output], api: api) }
                }
                if let file = files[item.index] { ShareLink(item: file) } else { ProgressView() }
                Spacer()
                Button("Delete", systemImage: "trash", role: .destructive) { confirmDelete = true }
            }
        }
        .confirmationDialog("Delete this \(item.isVideo ? "video" : "image") from the Mac?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete from Atelier and the Mac's disk", role: .destructive) {
                Task {
                    do {
                        try await api.delete(job, index: item.index)
                        guard let left = api.jobs.first(where: { $0.id == job.id }), !left.outputs.isEmpty else { return dismiss() }
                        job = left
                        current = min(current, left.outputs.count - 1)
                        files = [:]
                    } catch {
                        message = error.localizedDescription
                    }
                }
            }
        }
        .task(id: "\(job.id)-\(current)-\(job.outputs.count)") {
            let shown = item
            if files[shown.index] == nil, let file = try? await api.download(shown.output) { files[shown.index] = file }
        }
    }

    @ViewBuilder private func media(_ item: GalleryItem) -> some View {
        if item.isVideo, let url = api.mediaURL(item.output, full: true) {
            VideoPlayer(player: AVPlayer(url: url)).aspectRatio(16 / 9, contentMode: .fit)
        } else {
            AsyncImage(url: api.mediaURL(item.output, full: true)) { image in
                image.resizable().scaledToFit()
            } placeholder: {
                ProgressView().frame(maxWidth: .infinity, minHeight: 240)
            }
        }
    }

    private func arrow(_ symbol: String, to index: Int) -> some View {
        Button { withAnimation { current = index } } label: {
            Image(systemName: symbol).font(.headline).padding(10).background(.black.opacity(0.45), in: .circle).foregroundStyle(.white)
        }
        .buttonStyle(.plain)
        .opacity(job.outputs.indices.contains(index) ? 1 : 0)
        .disabled(!job.outputs.indices.contains(index))
        .accessibilityLabel(symbol == "chevron.left" ? "Previous" : "Next")
    }
}
