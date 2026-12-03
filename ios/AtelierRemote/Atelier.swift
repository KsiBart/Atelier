// Talks to one Atelier on the network: the same REST API the Mac app's window uses (docs/API.md).

import Foundation
import Observation
import Security

/// A JSON scalar: job params are flat dictionaries of these.
enum JSONValue: Codable, Hashable {
    case string(String), number(Double), bool(Bool), null

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else { self = .null } // nested values are never used by the app
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let s): try c.encode(s)
        case .number(let n): try c.encode(n)
        case .bool(let b): try c.encode(b)
        case .null: try c.encodeNil()
        }
    }

    var double: Double? { if case .number(let n) = self { return n }; return nil }
    var int: Int? { double.map { Int($0) } }
    var string: String? { if case .string(let s) = self { return s }; return nil }
    var bool: Bool? { if case .bool(let b) = self { return b }; return nil }
}

struct Job: Codable, Identifiable, Hashable {
    let id: String
    let kind: String
    let model: String
    var params: [String: JSONValue]
    var state: String
    var progress: Double
    var stage: String
    var outputs: [String]
    var error: String?
    var created: Double
    var started: Double?
    var finished: Double?

    var isActive: Bool { state == "queued" || state == "running" }
    /// Finished or cancelled with at least one image: a cancelled run keeps what it finished.
    var hasResults: Bool { (state == "done" || state == "cancelled") && !outputs.isEmpty }

    /// "~40s left" from the pace so far, like the Mac app; nil until there is enough progress to judge.
    var timeLeft: String? {
        guard state == "running", let started, progress >= 0.05 else { return nil }
        let rest = (Date().timeIntervalSince1970 - started) * (1 - progress) / progress
        return rest < 60 ? "~\(max(1, Int(rest)))s left" : "~\(Int((rest / 60).rounded()))m left"
    }
    var prompt: String { params["prompt"]?.string ?? "" }
    var seconds: Int? { started.flatMap { s in finished.map { Int($0 - s) } } }
}

struct ModelInfo: Codable, Identifiable, Hashable {
    struct Status: Codable, Hashable { let state: String }
    let id: String
    let name: String
    let kind: String
    let description: String?
    let defaults: [String: JSONValue]
    let status: Status
    var installed: Bool { status.state == "installed" }
}

/// An example input the Mac app ships (assets/samples/index.json).
struct Sample: Codable, Hashable, Identifiable {
    var id: String { file }
    let file: String
    let label: String
    let use: [String]
}

/// An example from the Mac's "Examples…" menu: a prompt and any form settings (width, height, count, steps, guidance, seconds, fast).
struct ExamplePrompt: Codable, Hashable {
    let label: String
    let prompt: String
    var negativePrompt: String?
    var params: [String: JSONValue]?
    enum CodingKeys: String, CodingKey { case label, prompt, negativePrompt = "negative_prompt", params }
}

struct Examples: Codable {
    var image: [ExamplePrompt]
    var video: [ExamplePrompt]

    /// The copy of atelier/prompts.json in the app, for offline mode.
    static let bundled: Examples? = Bundle.main.url(forResource: "prompts", withExtension: "json")
        .flatMap { try? Data(contentsOf: $0) }.flatMap { try? JSONDecoder().decode(Examples.self, from: $0) }
}

struct ServerInfo: Codable {
    let name: String
    let version: String
    let keyRequired: Bool
    enum CodingKeys: String, CodingKey { case name, version, keyRequired = "key_required" }
}

struct SystemStats: Codable {
    struct Engine: Codable, Hashable { let name: String; let memory: Double? }
    let cpuPercent: Double
    let ramTotal: Double
    let ramUsed: Double
    let gpuLimit: Double
    let gpuUtil: Double?
    let gpuMemUsed: Double?
    let engines: [Engine]
    enum CodingKeys: String, CodingKey {
        case engines, cpuPercent = "cpu_percent", ramTotal = "ram_total", ramUsed = "ram_used",
             gpuLimit = "gpu_limit", gpuUtil = "gpu_util", gpuMemUsed = "gpu_mem_used"
    }
}

struct Server: Codable, Hashable {
    var name: String
    var url: String // http://host:port, no trailing slash
}

struct AtelierError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

@MainActor @Observable
final class Atelier {
    private(set) var server: Server?
    var key = "" { didSet { if let server { Keychain.set(key, for: server.url) } } }
    var info: ServerInfo?
    var models: [ModelInfo] = []
    var jobs: [Job] = []
    /// The Mac's example prompts (GET /api/prompts), loaded once per connection; nil until then or on an older Mac.
    var examples: Examples?
    /// "Mac-Studio" for the chosen server ("Atelier on Mac-Studio" as Bonjour names it, or the host of a typed address).
    var macName: String? { server.map { $0.name.replacingOccurrences(of: "Atelier on ", with: "") } }

    init() {
        if let data = UserDefaults.standard.data(forKey: "server"), let saved = try? JSONDecoder().decode(Server.self, from: data) {
            server = saved
            key = Keychain.get(saved.url)
        }
    }

    /// Switch to another Atelier and check it answers.
    func connect(_ new: Server) async throws {
        server = new
        key = Keychain.get(new.url)
        UserDefaults.standard.set(try? JSONEncoder().encode(new), forKey: "server")
        info = nil
        models = []
        jobs = []
        examples = nil
        info = try await get("/api/info")
        try await refresh()
    }

    func refreshJobs() async throws { jobs = try await get("/api/jobs") }

    func refresh() async throws {
        info = try await get("/api/info")
        models = try await get("/api/models")
        jobs = try await get("/api/jobs")
        if examples == nil { examples = try? await get("/api/prompts") }
    }

    // MARK: jobs

    func submit(kind: String, model: String, params: [String: JSONValue]) async throws -> Job {
        struct New: Encodable { let kind: String; let model: String; let params: [String: JSONValue] }
        let job: Job = try await decode(request("POST", "/api/jobs", body: JSONEncoder().encode(New(kind: kind, model: model, params: params))))
        jobs.insert(job, at: 0)
        return job
    }

    /// Follow a job until it ends, calling `update` with each new state.
    func follow(_ id: String, update: (Job) -> Void) async throws -> Job {
        while true {
            let job: Job = try await get("/api/jobs/\(id)?wait=2")
            update(job)
            if let i = jobs.firstIndex(where: { $0.id == id }) { jobs[i] = job }
            if !job.isActive { return job }
        }
    }

    func cancel(_ id: String) async throws { _ = try await request("POST", "/api/jobs/\(id)/cancel") }

    /// Delete one output of a job from the Mac's disk (the whole job when it was the last one).
    func delete(_ job: Job, index: Int) async throws {
        _ = try await request("DELETE", "/api/jobs/\(job.id)?index=\(index)")
        jobs = try await get("/api/jobs")
    }

    /// Delete a whole run (every image of it) from the Mac's disk.
    func deleteRun(_ job: Job) async throws {
        _ = try await request("DELETE", "/api/jobs/\(job.id)")
        jobs = try await get("/api/jobs")
    }

    /// Example inputs for `use` ("start" for Video). Older Macs have none: an empty list, never an error.
    func samples(for use: String) async -> [Sample] {
        let all: [Sample] = (try? await get("/assets/samples/index.json")) ?? []
        return all.filter { $0.use.contains(use) }
    }

    func sampleURL(_ sample: Sample) -> URL? {
        guard let server else { return nil }
        let key = key.isEmpty ? "" : "?key=\(key.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "")"
        return URL(string: "\(server.url)/assets/samples/\(sample.file.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sample.file)\(key)")
    }

    /// Use an example like an upload: the Mac copies it into uploads and returns its name.
    func useSample(_ sample: Sample) async throws -> String {
        struct Stored: Decodable { let name: String }
        let stored: Stored = try await decode(request("POST", "/api/samples/\(sample.file.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sample.file)"))
        return stored.name
    }

    func upload(_ data: Data, name: String) async throws -> String {
        struct Stored: Decodable { let name: String }
        let stored: Stored = try await decode(request("PUT", "/api/uploads/\(name)", body: data, contentType: "application/octet-stream"))
        return stored.name
    }

    func system() async throws -> SystemStats { try await get("/api/system") }

    /// The newest step preview of a running image job (a small JPEG), or nil before the first step and after the end.
    func preview(_ id: String) async -> Data? { try? await request("GET", "/api/jobs/\(id)/preview") }

    /// A result's file. `full` asks for the big view (the Mac app keeps it apart from thumbnails).
    func mediaURL(_ output: String, full: Bool = false) -> URL? {
        guard let server else { return nil }
        var query: [String] = full ? ["view"] : []
        if !key.isEmpty { query.append("key=\(key.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "")") }
        let path = output.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? output
        return URL(string: "\(server.url)/outputs/\(path)" + (query.isEmpty ? "" : "?" + query.joined(separator: "&")))
    }

    /// Download a result to a temporary file (for sharing and saving to Photos).
    func download(_ output: String) async throws -> URL {
        guard let url = mediaURL(output, full: true) else { throw AtelierError(message: "Choose an Atelier first.") }
        let (tmp, response) = try await URLSession.shared.download(from: url)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw AtelierError(message: "Could not download the file.") }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("Atelier-" + (output as NSString).lastPathComponent)
        try? FileManager.default.removeItem(at: file)
        try FileManager.default.moveItem(at: tmp, to: file)
        return file
    }

    // MARK: HTTP

    func get<T: Decodable>(_ path: String) async throws -> T { try decode(await request("GET", path)) }

    private func decode<T: Decodable>(_ data: Data) throws -> T {
        do { return try JSONDecoder().decode(T.self, from: data) }
        catch { throw AtelierError(message: "Unexpected answer from Atelier. Is the Mac app up to date?") }
    }

    private func request(_ method: String, _ path: String, body: Data? = nil, contentType: String = "application/json") async throws -> Data {
        guard let server, let url = URL(string: server.url + path) else { throw AtelierError(message: "Choose an Atelier first.") }
        var request = URLRequest(url: url, timeoutInterval: path.contains("wait=") ? 60 : 20)
        request.httpMethod = method
        request.httpBody = body
        if body != nil { request.setValue(contentType, forHTTPHeaderField: "Content-Type") }
        if !key.isEmpty { request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization") }
        let data: Data, response: URLResponse
        do { (data, response) = try await URLSession.shared.data(for: request) }
        catch { throw AtelierError(message: "Can't reach \(server.name). Is the Mac awake, Atelier open and sharing on?") }
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(code) else {
            let detail = (try? JSONDecoder().decode([String: String].self, from: data))?["detail"]
            switch code {
            case 401: throw AtelierError(message: "This Atelier needs its access key. Enter it under Servers.")
            case 403: throw AtelierError(message: "Atelier refused: turn on Settings → Network → Share on local network on the Mac.")
            default: throw AtelierError(message: detail ?? "Atelier answered \(code).")
            }
        }
        return data
    }
}

/// Access keys live in the Keychain, one per server address.
enum Keychain {
    private static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "atelier.access-key", kSecAttrAccount as String: account]
    }

    static func get(_ account: String) -> String {
        var q = query(account)
        q[kSecReturnData as String] = true
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return "" }
        return String(decoding: data, as: UTF8.self)
    }

    static func set(_ value: String, for account: String) {
        SecItemDelete(query(account) as CFDictionary)
        guard !value.isEmpty else { return }
        var q = query(account)
        q[kSecValueData as String] = Data(value.utf8)
        SecItemAdd(q as CFDictionary, nil)
    }
}
