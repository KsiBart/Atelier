// The Mac's live state: GPU, GPU memory, RAM, CPU, the running job and the loaded models.

import SwiftUI

struct MonitorScreen: View {
    @Environment(Atelier.self) private var api
    @State private var stats: SystemStats?
    @State private var error: String?

    var body: some View {
        ScrollView {
            if let error { Text(error).foregroundStyle(.red).padding() }
            if let s = stats {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 12)], spacing: 12) {
                    Meter(title: "GPU", fraction: (s.gpuUtil ?? 0) / 100, value: "\(Int(s.gpuUtil ?? 0))%")
                    Meter(title: "GPU memory", fraction: (s.gpuMemUsed ?? 0) / max(s.gpuLimit, 1), value: gb(s.gpuMemUsed ?? 0), total: gb(s.gpuLimit))
                    Meter(title: "RAM", fraction: s.ramUsed / max(s.ramTotal, 1), value: gb(s.ramUsed), total: gb(s.ramTotal))
                    Meter(title: "CPU", fraction: s.cpuPercent / 100, value: "\(Int(s.cpuPercent))%")
                }
                .padding()

                let running = api.jobs.filter { $0.state == "running" }
                let waiting = api.jobs.filter { $0.state == "queued" }.sorted { $0.created < $1.created }
                GroupBox(running.isEmpty && waiting.isEmpty ? "Jobs" : "Jobs · \(running.count) running · \(waiting.count) waiting") {
                    VStack(alignment: .leading, spacing: 14) {
                        if running.isEmpty && waiting.isEmpty {
                            Text("Idle").foregroundStyle(.secondary)
                        }
                        ForEach(running) { job in
                            VStack(alignment: .leading, spacing: 4) {
                                Label(job.prompt.isEmpty ? job.kind.capitalized : job.prompt, systemImage: job.kind == "video" ? "film" : "photo").lineLimit(1)
                                JobProgress(job: job)
                            }
                        }
                        ForEach(Array(waiting.enumerated()), id: \.element.id) { n, job in
                            HStack {
                                Text("\(n + 1).").monospacedDigit().foregroundStyle(.secondary)
                                Label(job.prompt.isEmpty ? job.kind.capitalized : job.prompt, systemImage: job.kind == "video" ? "film" : "photo").lineLimit(1)
                                Spacer()
                                Button("Remove", systemImage: "xmark.circle") { Task { try? await api.cancel(job.id) } }
                                    .labelStyle(.iconOnly).foregroundStyle(.secondary)
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.horizontal)

                GroupBox("Loaded models") {
                    if s.engines.isEmpty {
                        Text("None: memory is free").foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
                    }
                    ForEach(s.engines, id: \.self) { engine in
                        LabeledContent(engine.name.replacingOccurrences(of: "_", with: " "), value: engine.memory.map(gb) ?? "loaded")
                    }
                }
                .padding()
            } else if error == nil {
                ProgressView().padding(.top, 80)
            }
        }
        .navigationTitle("Monitor")
        .navigationDestination(for: GalleryItem.self) { DetailView(item: $0) }
        .task {
            while !Task.isCancelled { // jobs come from the app-wide refresh (RootView); the machine every second
                do { stats = try await api.system(); error = nil } catch { self.error = error.localizedDescription }
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }

    private func gb(_ bytes: Double) -> String { String(format: "%.1f GB", bytes / 1_073_741_824) }
}

private struct Meter: View {
    let title: String
    let fraction: Double
    let value: String
    var total: String?

    var body: some View {
        VStack(spacing: 8) {
            Gauge(value: min(max(fraction, 0), 1)) { EmptyView() } currentValueLabel: { Text(value).font(.caption2.monospacedDigit()) }
                .gaugeStyle(.accessoryCircularCapacity)
                .tint(fraction > 0.85 ? .red : .accentColor)
                .scaleEffect(1.5)
                .frame(height: 80)
            Text(title).font(.headline)
            Text(total.map { "of \($0)" } ?? " ").font(.caption).foregroundStyle(.secondary) // same height in every card
        }
        .frame(maxWidth: .infinity, alignment: .top)
        .padding(.vertical, 12)
        .background(.quaternary.opacity(0.5), in: .rect(cornerRadius: 14))
    }
}
