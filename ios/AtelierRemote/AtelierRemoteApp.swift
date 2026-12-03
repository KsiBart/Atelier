// The Atelier iPhone app: a remote for an Atelier running on a Mac on the same Wi-Fi.
// Tabs become a sidebar on wide screens (the iPhone Duo's inner screen, iPad).

import Observation
import SwiftUI

enum Screen: Hashable { case image, video, gallery, monitor, servers }

struct ImageForm {
    static let shapes: [(String, Int, Int)] = [("1:1", 1024, 1024), ("4:3", 1184, 880), ("3:4", 880, 1184), ("16:9", 1360, 768), ("9:16", 768, 1360), ("2K", 2048, 2048)]
    var model = "qwen-image-2.1"
    var prompt = ""
    var negative = ""
    var shape = "1:1"
    var count = 1
    var steps = 40
    var guidance = 1.0
    var seed = ""
}

struct VideoForm {
    static let shapes: [(String, Int, Int)] = [("16:9", 1280, 704), ("9:16", 704, 1280), ("1:1", 960, 960), ("3:2", 768, 512)]
    var model = "ltx-2.5"
    var prompt = ""
    var negative = ""
    var shape = "16:9"
    var seconds = 5
    var fast = false
    var seed = ""
}

@MainActor @Observable
final class AppState {
    var screen: Screen = .image
    var image = ImageForm()
    var video = VideoForm()

    /// Fill a form from a finished job and open its screen ("Reuse" in the gallery).
    func reuse(_ job: Job) {
        let p = job.params
        let seed = p["seed"]?.int.map(String.init) ?? ""
        if job.kind == "image" {
            image.model = job.model
            image.prompt = job.prompt
            image.negative = p["negative_prompt"]?.string ?? ""
            image.shape = ImageForm.shapes.first { $0.1 == p["width"]?.int && $0.2 == p["height"]?.int }?.0 ?? image.shape
            image.count = p["count"]?.int ?? 1
            image.steps = p["steps"]?.int ?? image.steps
            image.guidance = p["guidance"]?.double ?? image.guidance
            image.seed = seed
            screen = .image
        } else if job.kind == "video" {
            video.model = job.model
            video.prompt = job.prompt
            video.negative = p["negative_prompt"]?.string ?? ""
            video.shape = VideoForm.shapes.first { $0.1 == p["width"]?.int && $0.2 == p["height"]?.int }?.0 ?? video.shape
            if let frames = p["frames"]?.int, let fps = p["fps"]?.int, fps > 0 { video.seconds = max(2, min(10, (frames - 1) / fps)) }
            video.fast = p["fast"]?.bool ?? false
            video.seed = seed
            screen = .video
        }
    }
}

@main
struct AtelierRemoteApp: App {
    @State private var api = Atelier()
    @State private var app = AppState()

    var body: some Scene {
        WindowGroup {
            RootView().environment(api).environment(app)
        }
    }
}

struct RootView: View {
    @Environment(Atelier.self) private var api
    @Environment(AppState.self) private var app

    var body: some View {
        @Bindable var app = app
        TabView(selection: $app.screen) {
            Tab("Image", systemImage: "photo", value: Screen.image) { NavigationStack { ImageScreen() } }
            Tab("Video", systemImage: "film", value: Screen.video) { NavigationStack { VideoScreen() } }
            Tab("Gallery", systemImage: "square.grid.2x2", value: Screen.gallery) { NavigationStack { GalleryScreen() } }
            Tab("Monitor", systemImage: "gauge.with.dots.needle.33percent", value: Screen.monitor) { NavigationStack { MonitorScreen() } }
            Tab("Servers", systemImage: "desktopcomputer", value: Screen.servers) { NavigationStack { ServersScreen() } }
        }
        .tabViewStyle(.sidebarAdaptable)
        .task {
            if api.server == nil { app.screen = .servers } else { try? await api.refresh() }
        }
    }
}
