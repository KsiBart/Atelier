// Every result on the connected Atelier: open with its settings, save to Photos, share, reuse, delete.

import AVKit
import Photos
import SwiftUI

struct GalleryItem: Identifiable, Hashable {
    let job: Job
    let index: Int
    var id: String { "\(job.id)-\(index)" }
    var output: String { job.outputs[index] }
    var isVideo: Bool { ["mp4", "mov", "webm", "m4v"].contains((output as NSString).pathExtension.lowercased()) }
}

struct Thumbnail: View {
    @Environment(Atelier.self) private var api
    let item: GalleryItem
    @State private var frame: UIImage?

    var body: some View {
        Color.secondary.opacity(0.12)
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
            .clipShape(.rect(cornerRadius: 8))
            .task(id: item.id) {
                guard item.isVideo, frame == nil, let url = api.mediaURL(item.output) else { return }
                let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
                generator.appliesPreferredTrackTransform = true
                generator.maximumSize = CGSize(width: 400, height: 400)
                if let image = try? await generator.image(at: CMTime(seconds: 0.1, preferredTimescale: 600)).image { frame = UIImage(cgImage: image) }
            }
    }
}

struct GalleryScreen: View {
    @Environment(Atelier.self) private var api
    @State private var filter = "all"
    @State private var error: String?

    private var items: [GalleryItem] {
        api.jobs
            .filter { $0.state == "done" && (filter == "all" || $0.kind == filter) }
            .flatMap { job in job.outputs.indices.map { GalleryItem(job: job, index: $0) } }
    }

    var body: some View {
        ScrollView {
            Picker("Show", selection: $filter) {
                Text("All").tag("all")
                Text("Images").tag("image")
                Text("Videos").tag("video")
            }
            .pickerStyle(.segmented)
            .padding(.horizontal)
            if let error { Text(error).foregroundStyle(.red).padding() }
            if items.isEmpty && error == nil {
                ContentUnavailableView("Nothing here yet", systemImage: "photo.on.rectangle", description: Text("Results from this Atelier show up here."))
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 110), spacing: 4)], spacing: 4) {
                ForEach(items) { item in
                    NavigationLink(value: item) { Thumbnail(item: item).aspectRatio(1, contentMode: .fill) }
                        .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 4)
        }
        .navigationTitle("Gallery")
        .navigationDestination(for: GalleryItem.self) { DetailView(item: $0) }
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do { try await api.refresh(); error = nil } catch { self.error = error.localizedDescription }
    }
}

struct DetailView: View {
    @Environment(Atelier.self) private var api
    @Environment(AppState.self) private var app
    @Environment(\.dismiss) private var dismiss
    let item: GalleryItem
    @State private var file: URL?
    @State private var message: String?
    @State private var confirmDelete = false

    var body: some View {
        let p = item.job.params
        List {
            Section {
                Group {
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
                .listRowInsets(EdgeInsets())
            }
            if !item.job.prompt.isEmpty {
                Section("Prompt") { Text(item.job.prompt).textSelection(.enabled) }
            }
            Section("Settings") {
                LabeledContent("Model", value: api.models.first { $0.id == item.job.model }?.name ?? item.job.model)
                if let w = p["width"]?.int, let h = p["height"]?.int { LabeledContent("Size", value: "\(w) × \(h)") }
                if let seed = p["seed"]?.int { LabeledContent("Seed", value: String(seed)) }
                if let steps = p["steps"]?.int { LabeledContent("Steps", value: String(steps)) }
                if let seconds = item.job.seconds { LabeledContent("Took", value: "\(seconds) s") }
                LabeledContent("Created", value: Date(timeIntervalSince1970: item.job.created).formatted(date: .abbreviated, time: .shortened))
            }
            if let message { Section { Text(message).foregroundStyle(.secondary) } }
        }
        .navigationTitle(item.job.kind == "video" ? "Video" : "Image")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .bottomBar) {
                if item.job.kind == "image" || item.job.kind == "video" {
                    Button("Reuse", systemImage: "arrow.uturn.backward") { app.reuse(item.job) }
                }
                Spacer()
                Button("Save to Photos", systemImage: "square.and.arrow.down") { Task { await saveToPhotos() } }
                    .disabled(file == nil)
                if let file { ShareLink(item: file) } else { ProgressView() }
                Spacer()
                Button("Delete", systemImage: "trash", role: .destructive) { confirmDelete = true }
            }
        }
        .confirmationDialog("Delete this \(item.isVideo ? "video" : "image") from the Mac?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete from Atelier and the Mac's disk", role: .destructive) {
                Task {
                    do { try await api.delete(item.job, index: item.index); dismiss() }
                    catch { message = error.localizedDescription }
                }
            }
        }
        .task { file = try? await api.download(item.output) }
    }

    private func saveToPhotos() async {
        guard let file else { return }
        let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard status == .authorized || status == .limited else {
            message = "Allow Atelier to add photos in Settings → Privacy → Photos."
            return
        }
        do {
            try await PHPhotoLibrary.shared().performChanges {
                PHAssetCreationRequest.forAsset().addResource(with: item.isVideo ? .video : .photo, fileURL: file, options: nil)
            }
            message = "Saved to Photos."
        } catch {
            message = "Could not save: \(error.localizedDescription)"
        }
    }
}
