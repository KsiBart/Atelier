// Generating on this iPhone (offline mode, see ios/OFFLINE_PLAN.md): the phone's memory, the model on disk, the engine and
// the results made here. The model is FLUX.2 [klein] 4B, 4-bit (Apache 2.0), run by mlx-swift-image's FluxKlein (MIT, vendored).

import FluxKlein
import Foundation
import MLX
import MLXImageCore
import Observation
import os
import UIKit

/// How much memory this phone has, and how much iOS lets Atelier use right now.
enum DeviceMemory {
    static var total: UInt64 { ProcessInfo.processInfo.physicalMemory }
    /// What this app may still allocate before iOS stops it (includes the increased-memory-limit entitlement).
    static var available: UInt64 { UInt64(os_proc_available_memory()) }

    static func gb(_ bytes: UInt64) -> String { String(format: "%.1f GB", Double(bytes) / 1_073_741_824) }
    static var summary: String { available > 0 ? "RAM \(gb(total)), available to Atelier \(gb(available))" : "RAM \(gb(total))" } // 0 in the Simulator
}

/// One line per on-device run in Documents/klein.log (also printed), to read back after a test on the phone.
enum KleinLog {
    static func write(_ line: String) {
        print(line)
        let file = URL.documentsDirectory.appending(path: "klein.log")
        let entry = Data("\(Date().formatted(.iso8601)) \(line)\n".utf8)
        if let handle = try? FileHandle(forWritingTo: file) { handle.seekToEndOfFile(); handle.write(entry); try? handle.close() }
        else { try? entry.write(to: file) }
    }
}

// MARK: - The model on disk

/// FLUX.2 [klein] 4B, 4-bit, in the layout FluxKlein reads. Downloaded on request, stored outside iCloud backup, deletable.
@MainActor @Observable
final class KleinModel {
    enum State: Equatable { case absent, downloading(Double), ready, failed(String) }

    static let name = "FLUX.2 klein 4B"
    /// The Apache-2.0 4B weights only (the 9B klein is non-commercial), at a fixed revision so the files never change under us.
    private static let repo = "mflux-community/flux2-klein-4b-mflux-q4"
    private static let revision = "794cd159538149ad9830848508c31f0ea7088e58"
    private static let files: [(path: String, size: Int64)] = [
        ("text_encoder/0.safetensors", 2_135_435_237), ("text_encoder/1.safetensors", 127_582_075),
        ("text_encoder/model.safetensors.index.json", 51_332),
        ("tokenizer/chat_template.jinja", 4_168), ("tokenizer/tokenizer.json", 11_422_650), ("tokenizer/tokenizer_config.json", 376),
        ("transformer/0.safetensors", 2_145_323_769), ("transformer/1.safetensors", 34_727_728),
        ("transformer/model.safetensors.index.json", 26_908),
        ("vae/0.safetensors", 165_107_888), ("vae/model.safetensors.index.json", 17_547),
    ]
    static let size = files.reduce(0) { $0 + $1.size }

    private(set) var state: State = .absent
    var wifiOnly = UserDefaults.standard.object(forKey: "model.wifiOnly") as? Bool ?? true {
        didSet { UserDefaults.standard.set(wifiOnly, forKey: "model.wifiOnly") }
    }
    private var task: Task<Void, Never>?
    /// Called once a download completes (the app then switches to this iPhone if no Mac is connected).
    var onReady: (() -> Void)?

    nonisolated static var directory: URL {
        URL.applicationSupportDirectory.appending(path: "Models/flux2-klein-4b-q4", directoryHint: .isDirectory)
    }
    nonisolated private static var partial: URL { directory.deletingLastPathComponent().appending(path: "flux2-klein-4b-q4.partial", directoryHint: .isDirectory) }

    init() { state = FileManager.default.fileExists(atPath: Self.directory.path) ? .ready : .absent }

    var isReady: Bool { state == .ready }

    func download() {
        guard task == nil, state != .ready else { return }
        let free = (try? URL.applicationSupportDirectory.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]))?
            .volumeAvailableCapacityForImportantUsage ?? .max
        guard free > Self.size + 500_000_000 else {
            state = .failed("Not enough space: needs \(ByteCountFormatter.string(fromByteCount: Self.size, countStyle: .file)) free.")
            return
        }
        state = .downloading(0)
        let config = URLSessionConfiguration.default
        config.allowsCellularAccess = !wifiOnly
        config.allowsExpensiveNetworkAccess = !wifiOnly
        config.waitsForConnectivity = true
        let session = URLSession(configuration: config)
        // shortcut: downloads only while the app is open, resuming file by file; a background URLSession would keep going when it is closed
        UIApplication.shared.isIdleTimerDisabled = true // the screen must not lock: the download stops when the app is in the background
        task = Task {
            defer { task = nil; session.invalidateAndCancel(); UIApplication.shared.isIdleTimerDisabled = false }
            do {
                try FileManager.default.createDirectory(at: Self.partial, withIntermediateDirectories: true)
                var done: Int64 = 0
                for file in Self.files {
                    let target = Self.partial.appending(path: file.path)
                    if (try? FileManager.default.attributesOfItem(atPath: target.path)[.size] as? Int64) == file.size { done += file.size; continue }
                    let url = URL(string: "https://huggingface.co/\(Self.repo)/resolve/\(Self.revision)/\(file.path)")!
                    let before = done
                    let progress = ProgressDelegate { [weak self] written in
                        let fraction = Double(before + written) / Double(Self.size)
                        Task { @MainActor in
                            // redraw at most every 0.2 %: the delegate fires hundreds of times a second
                            if case .downloading(let shown) = self?.state, fraction - shown < 0.002 { return }
                            self?.state = .downloading(fraction)
                        }
                    }
                    let (tmp, response) = try await session.download(from: url, delegate: progress)
                    guard (response as? HTTPURLResponse)?.statusCode == 200,
                          (try FileManager.default.attributesOfItem(atPath: tmp.path)[.size] as? Int64) == file.size else {
                        throw AtelierError(message: "The download of \(file.path) was incomplete. Try again.")
                    }
                    try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
                    try? FileManager.default.removeItem(at: target)
                    try FileManager.default.moveItem(at: tmp, to: target)
                    done += file.size
                }
                var folder = Self.partial
                var values = URLResourceValues()
                values.isExcludedFromBackup = true // 4.6 GB that can be downloaded again
                try folder.setResourceValues(values)
                try FileManager.default.moveItem(at: Self.partial, to: Self.directory)
                state = .ready
                onReady?()
            } catch is CancellationError {
                state = .absent
            } catch {
                state = .failed((error as? AtelierError)?.message ?? "Download stopped: \(error.localizedDescription)")
            }
        }
    }

    func cancelDownload() { task?.cancel() }

    func delete() {
        task?.cancel()
        try? FileManager.default.removeItem(at: Self.directory)
        try? FileManager.default.removeItem(at: Self.partial)
        state = .absent
    }
}

private final class ProgressDelegate: NSObject, URLSessionDownloadDelegate {
    let onBytes: @Sendable (Int64) -> Void
    init(_ onBytes: @escaping @Sendable (Int64) -> Void) { self.onBytes = onBytes }
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) { onBytes(totalBytesWritten) }
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {}
}

// MARK: - Results made on this iPhone

struct LocalResult: Codable, Identifiable, Hashable {
    let id: String
    let prompt: String
    let width: Int
    let height: Int
    let seed: UInt64
    let steps: Int
    let created: Double
    let seconds: Int
    var file: String { "\(id).png" }
}

/// The images generated on this phone, newest first (Documents/On this iPhone, with an index.json).
@MainActor @Observable
final class LocalGallery {
    private(set) var results: [LocalResult] = []
    static let folder = URL.documentsDirectory.appending(path: "On this iPhone", directoryHint: .isDirectory)
    private static var index: URL { folder.appending(path: "index.json") }

    init() { results = (try? JSONDecoder().decode([LocalResult].self, from: Data(contentsOf: Self.index))) ?? [] }

    func url(_ result: LocalResult) -> URL { Self.folder.appending(path: result.file) }

    func add(_ result: LocalResult, png: Data) throws {
        try FileManager.default.createDirectory(at: Self.folder, withIntermediateDirectories: true)
        try png.write(to: url(result), options: .atomic)
        results.insert(result, at: 0)
        try save()
    }

    func delete(_ result: LocalResult) {
        try? FileManager.default.removeItem(at: url(result))
        results.removeAll { $0.id == result.id }
        try? save()
    }

    private func save() throws { try JSONEncoder().encode(results).write(to: Self.index, options: .atomic) }
}

// MARK: - The engine

/// Runs klein on this phone, one image at a time, off the main thread. Keeps the model loaded between runs and lets go of it
/// when iOS warns about memory.
actor KleinEngine {
    static let shared = KleinEngine()
    private var generator: KleinGenerator?

    func unload() { generator = nil; MLX.Memory.clearCache() }

    /// Makes one image and returns its PNG. `onStep(step)` reports progress and may throw to stop.
    func generate(prompt: String, width: Int, height: Int, seed: UInt64, steps: Int,
                  onStep: @escaping @Sendable (Int) throws -> Void) throws -> Data {
        MLX.Memory.cacheLimit = 0 // keeps the peak at the live arrays (the phone has no memory to spare for a buffer cache)
        if generator == nil {
            KleinLog.write("Atelier klein: loading model; \(DeviceMemory.summary)")
            generator = try KleinGenerator(modelDirectory: KleinModel.directory)
            KleinLog.write("Atelier klein: model loaded; \(DeviceMemory.summary)")
        }
        let output = try generator!.generate(KleinGenerationRequest(prompt: prompt, width: width, height: height, seed: seed, steps: steps)) { step, _ in
            try onStep(step)
        }
        return try ImageOutput.encodePNG(pixels: output.pixels)
    }
}

/// A run on this phone: images one after another, progress, stop.
@MainActor @Observable
final class LocalRun {
    private(set) var running = false
    private(set) var stage = ""
    private(set) var progress = 0.0
    private(set) var made: [LocalResult] = []
    private(set) var error: String?
    private var stop = OSAllocatedUnfairLock(initialState: false)

    struct Stopped: Error {}

    func start(prompt: String, width: Int, height: Int, count: Int, steps: Int, seed: UInt64?, gallery: LocalGallery) {
        guard !running else { return }
        #if targetEnvironment(simulator)
        // MLX cannot run on the Simulator's GPU (no architecture name, no shared heaps): it would crash the app
        error = "Generating on the iPhone needs a real iPhone: the Simulator's GPU cannot run the model."
        return
        #endif
        running = true; error = nil; made = []; progress = 0; stage = "Loading \(KleinModel.name)"
        stop.withLock { $0 = false }
        let stop = stop
        Task {
            defer { running = false; stage = "" }
            for n in 0..<count {
                let seed = seed.map { $0 + UInt64(n) } ?? UInt64.random(in: 0...UInt64(UInt32.max))
                let started = Date()
                do {
                    let png = try await KleinEngine.shared.generate(prompt: prompt, width: width, height: height, seed: seed, steps: steps) { step in
                        if stop.withLock({ $0 }) { throw Stopped() }
                        Task { @MainActor in
                            self.stage = count > 1 ? "Image \(n + 1) of \(count) · step \(step)/\(steps)" : "Step \(step)/\(steps)"
                            self.progress = (Double(n) + Double(step) / Double(steps)) / Double(count)
                        }
                    }
                    let result = LocalResult(id: UUID().uuidString, prompt: prompt, width: width, height: height, seed: seed, steps: steps,
                                             created: Date().timeIntervalSince1970, seconds: Int(Date().timeIntervalSince(started)))
                    try gallery.add(result, png: png)
                    made.append(result)
                    KleinLog.write("Atelier klein: \(width)×\(height), \(steps) steps in \(result.seconds) s; \(DeviceMemory.summary)")
                } catch is Stopped {
                    return
                } catch {
                    self.error = "Could not generate on this iPhone: \(error)"
                    KleinLog.write("Atelier klein error: \(error)")
                    return
                }
            }
        }
    }

    func cancel() { stop.withLock { $0 = true } }
}
