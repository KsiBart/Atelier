// The app inside the DMG, named after the brand (brand.json → Info.plist), like its folders and logs. On first launch (or when this app is newer than the installed code) it shows a
// setup window while scripts/dmg/setup.sh unpacks the bundled source into ~/Library/Application Support/<name>/app
// and lets uv download Python and the engines. After that it starts the app straight away on every launch.
// Built by scripts/build_dmg.sh: swiftc -O Setup.swift -o "<Name>"
import AppKit

let fm = FileManager.default
let info = Bundle.main.infoDictionary ?? [:]
let name = info["CFBundleName"] as? String ?? "the app"  // the brand name: names the window, folders and logs
let appVersion = info["CFBundleShortVersionString"] as? String ?? "0.0.0"
let res = Bundle.main.resourceURL!
// ATELIER_SETUP_HOME: tests install into a throwaway folder instead of the real home
let home = ProcessInfo.processInfo.environment["ATELIER_SETUP_HOME"].map { URL(fileURLWithPath: $0) } ?? fm.homeDirectoryForCurrentUser
let supportRoot = home.appendingPathComponent("Library/Application Support")
let support = supportRoot.appendingPathComponent(name)
// A folder under a previous brand name moves to the current one once, with a link left at the old path (the same as
// config.move_previous_folders, which the app runs for the AI drive too).
func hasFiles(_ dir: URL) -> Bool {
    let items = fm.enumerator(at: dir, includingPropertiesForKeys: [.isRegularFileKey])
    while let item = items?.nextObject() as? URL {
        if (try? item.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true { return true }
    }
    return false
}
for old in (info["PreviousNames"] as? String ?? "").split(separator: ":").map({ supportRoot.appendingPathComponent(String($0)) }) {
    let isLink = (try? old.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink) ?? false
    if !isLink, fm.fileExists(atPath: old.path), fm.fileExists(atPath: support.path), !hasFiles(support) {
        try? fm.removeItem(at: support)  // only empty folders, made by anything that ran the app's code before the move
    }
    if !isLink, fm.fileExists(atPath: old.path), !fm.fileExists(atPath: support.path),
       (try? fm.moveItem(at: old, to: support)) != nil {
        try? fm.createSymbolicLink(at: old, withDestinationURL: support)
    }
}
let appDir = support.appendingPathComponent("app")
let python = appDir.appendingPathComponent(".venv/bin/python")
let logURL = home.appendingPathComponent("Library/Logs/\(name) setup.log")

func parts(_ v: String) -> [Int] { v.split(separator: ".").map { Int($0.prefix { $0.isNumber }) ?? 0 } }
func newer(_ a: String, than b: String) -> Bool {
    let x = parts(a), y = parts(b)
    for i in 0..<max(x.count, y.count) {
        let p = i < x.count ? x[i] : 0, q = i < y.count ? y[i] : 0
        if p != q { return p > q }
    }
    return false
}

func installed() -> String? {
    guard fm.isExecutableFile(atPath: python.path) else { return nil }
    return (try? String(contentsOf: appDir.appendingPathComponent(".installed-version"), encoding: .utf8))?
        .trimmingCharacters(in: .whitespacesAndNewlines)
}

/// Replace this process with the app itself, like the source launcher does (scripts/build_app.sh).
func startApp() -> Never {
    fm.changeCurrentDirectoryPath(appDir.path)
    let log = home.appendingPathComponent("Library/Logs/\(name) launch.log").path
    let fd = open(log, O_WRONLY | O_CREAT | O_APPEND, 0o644)
    if fd >= 0 { dup2(fd, 1); dup2(fd, 2) }
    let args = [python.path, "-m", "atelier.app"]
    var argv = args.map { strdup($0) } + [nil]
    execv(python.path, &argv)
    exit(1)
}

if let have = installed(), !newer(appVersion, than: have) { startApp() }

/// Progress bar in the app's violet → pink → amber gradient.
final class GradientBar: NSView {
    var doubleValue = 0.0 { didSet { needsDisplay = true } }
    override func draw(_ r: NSRect) {
        let track = NSBezierPath(roundedRect: bounds, xRadius: 3, yRadius: 3)
        NSColor(white: 1, alpha: 0.08).setFill(); track.fill()
        var fill = bounds; fill.size.width *= CGFloat(min(max(doubleValue, 0), 1))
        NSGradient(colors: [NSColor(red: 0.545, green: 0.361, blue: 0.965, alpha: 1),
                            NSColor(red: 0.925, green: 0.282, blue: 0.6, alpha: 1),
                            NSColor(red: 0.961, green: 0.651, blue: 0.357, alpha: 1)])?
            .draw(in: NSBezierPath(roundedRect: fill, xRadius: 3, yRadius: 3), angle: 0)
    }
}

// ---- setup window ----
final class Setup: NSObject, NSApplicationDelegate {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 560, height: 330), styleMask: [.titled, .closable],
                          backing: .buffered, defer: false)
    let title = NSTextField(labelWithString: "Setting up \(name)")
    let status = NSTextField(labelWithString: "Starting…")
    let detail = NSTextField(labelWithString: "")
    let bar = GradientBar()
    let retry = NSButton(title: "Try again", target: nil, action: nil)
    let showLog = NSButton(title: "Show log", target: nil, action: nil)
    var log: FileHandle?

    func applicationDidFinishLaunching(_ n: Notification) {
        NSApp.appearance = NSAppearance(named: .darkAqua)
        window.title = name
        window.center()
        window.backgroundColor = NSColor(red: 0.043, green: 0.043, blue: 0.055, alpha: 1)
        let icon = NSImageView(image: NSApp.applicationIconImage)
        title.font = .systemFont(ofSize: 22, weight: .semibold)
        let intro = NSTextField(wrappingLabelWithString:
            "First launch only: \(name) downloads Python and its engines (a few GB). Models come later, in the Models screen.")
        intro.textColor = .secondaryLabelColor
        status.font = .systemFont(ofSize: 14, weight: .medium)
        detail.textColor = .tertiaryLabelColor
        detail.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        detail.lineBreakMode = .byTruncatingMiddle
        bar.heightAnchor.constraint(equalToConstant: 6).isActive = true
        retry.target = self; retry.action = #selector(run)
        showLog.target = self; showLog.action = #selector(openLog)
        retry.isHidden = true; showLog.isHidden = true
        retry.bezelStyle = .rounded; showLog.bezelStyle = .rounded

        let head = NSStackView(views: [icon, title]); head.spacing = 14
        icon.widthAnchor.constraint(equalToConstant: 56).isActive = true
        icon.heightAnchor.constraint(equalToConstant: 56).isActive = true
        let buttons = NSStackView(views: [showLog, retry]); buttons.spacing = 10
        let stack = NSStackView(views: [head, intro, status, bar, detail, buttons])
        stack.orientation = .vertical; stack.alignment = .leading; stack.spacing = 14
        stack.edgeInsets = NSEdgeInsets(top: 28, left: 32, bottom: 28, right: 32)
        stack.setCustomSpacing(22, after: head)
        for v in [intro, bar, detail] { v.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -64).isActive = true }
        stack.widthAnchor.constraint(equalToConstant: 560).isActive = true
        intro.preferredMaxLayoutWidth = 496
        window.contentView = stack
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        run()
    }

    @objc func run() {
        retry.isHidden = true; showLog.isHidden = true
        bar.doubleValue = 0.02
        try? fm.createDirectory(at: support, withIntermediateDirectories: true)
        try? fm.createDirectory(at: logURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        fm.createFile(atPath: logURL.path, contents: nil)
        log = try? FileHandle(forWritingTo: logURL)

        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/zsh")
        p.arguments = [res.appendingPathComponent("setup.sh").path, res.path, support.path, appVersion, name]
        let pipe = Pipe()
        p.standardOutput = pipe; p.standardError = pipe
        var buffer = Data()
        pipe.fileHandleForReading.readabilityHandler = { [weak self] h in
            let d = h.availableData
            guard !d.isEmpty else { return }
            self?.log?.write(d)
            buffer.append(d)
            while let nl = buffer.firstIndex(of: 10) {
                let line = String(decoding: buffer[..<nl], as: UTF8.self)
                buffer.removeSubrange(...nl)
                DispatchQueue.main.async { self?.show(line) }
            }
        }
        p.terminationHandler = { [weak self] p in
            pipe.fileHandleForReading.readabilityHandler = nil
            DispatchQueue.main.async { self?.finished(p.terminationStatus) }
        }
        do { try p.run() } catch { finished(1) }
    }

    func show(_ line: String) {
        let f = line.split(separator: " ", maxSplits: 3).map(String.init)
        if f.count == 4, f[0] == "STEP", let n = Double(f[1]), let of = Double(f[2]) {
            status.stringValue = f[3]
            bar.doubleValue = (n - 1) / of + 0.05
        } else if !line.isEmpty, line != "DONE" {
            detail.stringValue = line  // uv's own lines: which package is downloading
            if bar.doubleValue < 0.9 { bar.doubleValue += 0.004 }
        }
    }

    func finished(_ code: Int32) {
        try? log?.close()
        if code == 0, installed() != nil {
            status.stringValue = "Done. Opening \(name)…"
            bar.doubleValue = 1
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { startApp() }
        } else {
            status.stringValue = "Setup stopped. Check your internet connection and try again."
            status.textColor = .systemRed
            retry.isHidden = false; showLog.isHidden = false
        }
    }

    @objc func openLog() { NSWorkspace.shared.open(logURL) }
    func applicationShouldTerminateAfterLastWindowClosed(_ a: NSApplication) -> Bool { true }
}

let app = NSApplication.shared
let delegate = Setup()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
