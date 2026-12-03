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
    var screen: Screen = .image { didSet { finished[screen] = nil; failed.remove(screen) } }
    var image = ImageForm()
    var video = VideoForm()
    /// Generate on this iPhone instead of a Mac (offline mode). Remembered between launches.
    var onDevice = UserDefaults.standard.bool(forKey: "onDevice") { didSet { UserDefaults.standard.set(onDevice, forKey: "onDevice") } }
    var local = LocalForm()
    let localRun = LocalRun()
    /// Jobs that ended while the user was on another tab: a badge on their tab until it is opened.
    private(set) var finished: [Screen: Int] = [:]
    private(set) var failed: Set<Screen> = []

    static func screen(for kind: String) -> Screen? { kind == "image" ? .image : kind == "video" ? .video : nil }

    private var running: Set<String> = []

    /// Note jobs that ended since they were last seen running, and badge their tab if it is not open.
    func note(_ jobs: [Job]) {
        for job in jobs {
            if job.isActive { running.insert(job.id); continue }
            guard running.remove(job.id) != nil, let tab = AppState.screen(for: job.kind), tab != screen else { continue }
            if job.state == "error" { failed.insert(tab) } else if job.hasResults { finished[tab, default: 0] += 1 }
        }
    }

    func badge(_ tab: Screen) -> Text? {
        if failed.contains(tab) { return Text("!") }
        return finished[tab].map { Text("\($0)") }
    }

    /// The shape closest to `width`×`height`: the same size if listed, otherwise the nearest aspect ratio.
    static func shape(_ shapes: [(String, Int, Int)], width: Int?, height: Int?) -> String? {
        guard let width, let height, width > 0, height > 0 else { return nil }
        if let same = shapes.first(where: { $0.1 == width && $0.2 == height }) { return same.0 }
        let ratio = log(Double(width) / Double(height))
        return shapes.filter { $0.0 != "2K" }.min { abs(log(Double($0.1) / Double($0.2)) - ratio) < abs(log(Double($1.1) / Double($1.2)) - ratio) }?.0
    }

    /// Fill the Image form from an example (the Mac's "Examples…" menu).
    func useImage(_ e: ExamplePrompt) {
        let p = e.params ?? [:]
        image.prompt = e.prompt
        image.negative = e.negativePrompt ?? ""
        if let shape = AppState.shape(ImageForm.shapes, width: p["width"]?.int, height: p["height"]?.int) { image.shape = shape }
        if let count = p["count"]?.int { image.count = count }
        if let steps = p["steps"]?.int { image.steps = steps }
        if let guidance = p["guidance"]?.double { image.guidance = guidance }
        // on this iPhone: the same aspect at the phone's size, at most 4 images; klein keeps its own steps (1–8)
        if let shape = AppState.shape(LocalForm.shapes, width: p["width"]?.int, height: p["height"]?.int) { local.shape = shape }
        if let count = p["count"]?.int { local.count = min(max(count, 1), 4) }
    }

    func useVideo(_ e: ExamplePrompt) {
        let p = e.params ?? [:]
        video.prompt = e.prompt
        video.negative = e.negativePrompt ?? ""
        if let shape = AppState.shape(VideoForm.shapes, width: p["width"]?.int, height: p["height"]?.int) { video.shape = shape }
        if let seconds = p["seconds"]?.int { video.seconds = min(max(seconds, 2), 10) }
        if let fast = p["fast"]?.bool { video.fast = fast }
    }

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
    @State private var model = KleinModel()
    @State private var gallery = LocalGallery()

    init() { print("Atelier memory: \(DeviceMemory.summary)") }

    var body: some Scene {
        WindowGroup {
            RootView().environment(api).environment(app).environment(model).environment(gallery)
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.didReceiveMemoryWarningNotification)) { _ in
                    Task { await KleinEngine.shared.unload() } // the model is loaded again on the next run
                }
        }
    }
}

struct RootView: View {
    @Environment(Atelier.self) private var api
    @Environment(AppState.self) private var app

    var body: some View {
        @Bindable var app = app
        let busy = Set(api.jobs.filter(\.isActive).compactMap { AppState.screen(for: $0.kind) })
        TabView(selection: $app.screen) {
            // a tab's icon turns into an hourglass while it has jobs running or waiting
            Tab("Image", systemImage: busy.contains(.image) || app.localRun.running ? "hourglass" : "photo", value: Screen.image) {
                NavigationStack { if app.onDevice { LocalImageScreen() } else { ImageScreen() } }
            }
                .badge(app.badge(.image))
            Tab("Video", systemImage: busy.contains(.video) ? "hourglass" : "film", value: Screen.video) {
                NavigationStack {
                    if app.onDevice { NeedsMacNotice(title: "Video", text: "Video needs the Mac: this iPhone makes images only. Choose your Mac under Servers to make videos.") }
                    else { VideoScreen() }
                }
            }
                .badge(app.badge(.video))
            Tab("Gallery", systemImage: "square.grid.2x2", value: Screen.gallery) { NavigationStack { GalleryScreen() } }
            Tab("Monitor", systemImage: "gauge.with.dots.needle.33percent", value: Screen.monitor) {
                NavigationStack {
                    if app.onDevice { NeedsMacNotice(title: "Monitor", text: "This iPhone is generating on its own. Monitor shows a Mac's GPU, memory and queue: choose a Mac under Servers.") }
                    else { MonitorScreen() }
                }
            }
            Tab("Servers", systemImage: "desktopcomputer", value: Screen.servers) { NavigationStack { ServersScreen() } }
        }
        .tabViewStyle(.sidebarAdaptable)
        .tint(Theme.accent)
        .task {
            if api.server == nil && !app.onDevice { app.screen = .servers } else { try? await api.refresh() }
            // keep the job list current for the tabs' activity: often while something runs, rarely otherwise
            while !Task.isCancelled {
                if api.server != nil {
                    if (try? await api.refreshJobs()) != nil { app.note(api.jobs) }
                }
                try? await Task.sleep(for: .seconds(api.jobs.contains(where: \.isActive) ? 2 : 6))
            }
        }
    }
}
