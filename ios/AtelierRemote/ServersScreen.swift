// Finds every Atelier sharing on this Wi-Fi (Bonjour `_atelier._tcp`, announced by the Mac app) and connects to one.

import Network
import Observation
import SwiftUI

@MainActor @Observable
final class Discovery {
    struct Found: Identifiable, Hashable {
        var id: String { name }
        let name: String
        var url: String?
        let keyRequired: Bool
    }

    private(set) var found: [Found] = []
    private var browser: NWBrowser?
    private var urls: [String: String] = [:]

    func start() {
        guard browser == nil else { return }
        let browser = NWBrowser(for: .bonjourWithTXTRecord(type: "_atelier._tcp", domain: nil), using: .tcp)
        browser.browseResultsChangedHandler = { [weak self] results, _ in
            Task { @MainActor in self?.update(results) }
        }
        browser.start(queue: .main)
        self.browser = browser
    }

    private func update(_ results: Set<NWBrowser.Result>) {
        found = results.compactMap { result -> Found? in
            guard case let .service(name, _, _, _) = result.endpoint else { return nil }
            var keyRequired = false
            if case let .bonjour(txt) = result.metadata {
                keyRequired = txt["key"] == "yes"
                if let url = txt["url"], url.hasPrefix("http") { urls[name] = url } // the Mac says where it is
            }
            if urls[name] == nil { resolve(result.endpoint, name: name) } // older Macs: connect once to learn it
            return Found(name: name, url: urls[name], keyRequired: keyRequired)
        }
        .sorted { $0.name < $1.name }
    }

    /// Bonjour gives a service name; connect once to learn its IPv4 address and port.
    private func resolve(_ endpoint: NWEndpoint, name: String) {
        let parameters = NWParameters.tcp
        (parameters.defaultProtocolStack.internetProtocol as? NWProtocolIP.Options)?.version = .v4
        let connection = NWConnection(to: endpoint, using: parameters)
        connection.stateUpdateHandler = { [weak self] state in
            switch state {
            case .ready:
                if case let .hostPort(host, port)? = connection.currentPath?.remoteEndpoint {
                    let address = "\(host)".split(separator: "%").first.map(String.init) ?? "\(host)"
                    Task { @MainActor in
                        guard let self else { return }
                        self.urls[name] = "http://\(address):\(port)"
                        self.found = self.found.map { $0.name == name ? Found(name: name, url: self.urls[name], keyRequired: $0.keyRequired) : $0 }
                    }
                }
                connection.cancel()
            case .failed:
                connection.cancel()
            // .waiting (a permission prompt, a firewall deciding): keep waiting, it becomes .ready once allowed
            default:
                break
            }
        }
        connection.start(queue: .main)
    }
}

struct ServersScreen: View {
    @Environment(Atelier.self) private var api
    @Environment(AppState.self) private var app
    @State private var discovery = Discovery()
    @State private var manual = ""
    @State private var message: String?
    @State private var busy = false
    @FocusState private var typing: Bool

    var body: some View {
        @Bindable var api = api
        List {
            GenerateOnSection()
            Section {
                if discovery.found.isEmpty {
                    Label("Looking for Atelier on this Wi-Fi…", systemImage: "antenna.radiowaves.left.and.right")
                        .foregroundStyle(.secondary)
                    Text("On the Mac: Atelier → Settings → Network → Share on local network, then restart Atelier.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                ForEach(discovery.found) { found in
                    Button {
                        if let url = found.url { connect(Server(name: found.name, url: url)) }
                    } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(found.name).foregroundStyle(.primary)
                                Text(found.url ?? "Finding its address…").font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if found.keyRequired { Image(systemName: "key.fill").foregroundStyle(.secondary).accessibilityLabel("Needs an access key") }
                            if !app.onDevice && api.server?.url == found.url { Image(systemName: "checkmark").foregroundStyle(.tint) }
                        }
                    }
                    .disabled(found.url == nil || busy)
                }
            } header: {
                FieldLabel(title: "Macs on this Wi-Fi")
            }
            .listRowBackground(Theme.panel)

            Section {
                TextField("http://my-mac.local:7860", text: $manual).focused($typing)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.URL)
                    .onSubmit(connectManual)
                Button("Connect", action: connectManual).disabled(manual.isEmpty || busy)
            } header: {
                FieldLabel(title: "Type an address")
            }
            .listRowBackground(Theme.panel)

            ModelSection()

            if let server = api.server {
                Section {
                    LabeledContent("Atelier", value: api.info.map { "\($0.name) \($0.version)" } ?? server.name)
                    LabeledContent("Address", value: server.url)
                    SecureField("Access key (if the Mac has one)", text: $api.key).focused($typing)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .onSubmit { connect(server) }
                    Button("Check connection") { connect(server) }.disabled(busy)
                } header: {
                    FieldLabel(title: "Connected")
                }
                .listRowBackground(Theme.panel)
            }

            if let message {
                Section { Text(message).foregroundStyle(message.hasPrefix("Connected") ? Theme.ok : Theme.err) }.listRowBackground(Theme.panel)
            }
        }
        .atelierPage()
        .foregroundStyle(Theme.text)
        .navigationTitle("Servers")
        .keyboardDone($typing)
        .task { discovery.start() }
    }

    private func connectManual() {
        var url = manual.trimmingCharacters(in: .whitespaces)
        while url.hasSuffix("/") { url.removeLast() }
        if !url.contains("://") { url = "http://" + url }
        connect(Server(name: URL(string: url)?.host ?? url, url: url))
    }

    private func connect(_ server: Server) {
        busy = true
        Task {
            defer { busy = false }
            do {
                try await api.connect(server)
                app.onDevice = false
                message = "Connected to \(api.info?.name ?? server.name)."
            } catch {
                message = error.localizedDescription
            }
        }
    }
}
