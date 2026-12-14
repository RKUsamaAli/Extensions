import AppIntents
import SwiftUI
import WidgetKit

struct ProxyEntry: TimelineEntry {
    let date: Date
    let list: WidgetList
    let tunnel: TunnelState
}

struct ProxyProvider: TimelineProvider {
    func placeholder(in context: Context) -> ProxyEntry {
        ProxyEntry(date: Date(), list: WidgetList(signedIn: true, selectedId: "1", items: [
            WidgetProxy(id: "1", name: "Spain 1", place: "ES", score: 92, stale: false, nowText: "Working · 320 ms"),
            WidgetProxy(id: "2", name: "Spain 2", place: "ES", score: 81, stale: false, nowText: "Working · 410 ms"),
            WidgetProxy(id: "3", name: "France 1", place: "FR", score: 64, stale: false, nowText: "Working · 900 ms"),
        ], rulesSummary: "Every site uses the proxy"), tunnel: TunnelState(status: .connected, profileId: "1", profileName: "Spain 1", exitIp: "203.0.113.7", latencyMs: 320))
    }

    func getSnapshot(in context: Context, completion: @escaping (ProxyEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : current())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ProxyEntry>) -> Void) {
        // The app and the tunnel reload the widget on every change; this is the fallback.
        completion(Timeline(entries: [current()], policy: .after(Date().addingTimeInterval(15 * 60))))
    }

    private func current() -> ProxyEntry {
        ProxyEntry(date: Date(), list: SharedStore.widgetList, tunnel: SharedStore.tunnelState)
    }
}

struct ProxyWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "ProxyWidget", provider: ProxyProvider()) { entry in
            ProxyWidgetView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName("ProxyDeck")
        .description("The proxy in use, its status now, and one-tap switching.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

struct ProxyWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: ProxyEntry

    private var on: Bool { entry.tunnel.isOn }
    private var currentId: String? { on ? entry.tunnel.profileId ?? entry.list.selectedId : entry.list.selectedId }
    private var current: WidgetProxy? { entry.list.items.first { $0.id == currentId } ?? entry.list.items.first }
    private var others: [WidgetProxy] { entry.list.items.filter { $0.id != current?.id } }

    var body: some View {
        if !entry.list.signedIn {
            VStack(alignment: .leading, spacing: 6) {
                Text("ProxyDeck").font(.headline)
                Text("Open the app and sign in.").font(.caption).foregroundStyle(.secondary)
            }
        } else {
            switch family {
            case .systemSmall: small
            case .systemLarge: list(count: 6)
            default: list(count: 3)
            }
        }
    }

    private var header: some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    Circle().fill(dotColor).frame(width: 8, height: 8)
                    Text(on ? entry.tunnel.statusText : "Off").font(.caption2).foregroundStyle(.secondary)
                }
                Text(current?.name ?? "No proxy").font(.headline).lineLimit(1)
                Text(nowText).font(.caption).foregroundStyle(entry.tunnel.status == .connected || !on ? Color.secondary : Color.red).lineLimit(1)
                if on, let ip = entry.tunnel.exitIp { Text(ip).font(.caption2.monospaced()).foregroundStyle(.secondary) }
            }
            Spacer(minLength: 4)
            if let s = current?.score { scoreBadge(s, stale: current?.stale ?? false) }
        }
    }

    private var small: some View {
        VStack(alignment: .leading, spacing: 8) {
            header
            Spacer(minLength: 0)
            Button(intent: SetConnectedIntent(value: !on)) {
                Label(on ? "Turn off" : "Connect", systemImage: on ? "power" : "bolt.fill")
                    .font(.caption.bold())
                    .frame(maxWidth: .infinity)
            }
            .tint(on ? Color.gray : Color.green)
        }
    }

    private func list(count: Int) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top) {
                header
                Button(intent: SetConnectedIntent(value: !on)) {
                    Image(systemName: on ? "power" : "bolt.fill")
                }
                .tint(on ? Color.gray : Color.green)
            }
            Divider()
            ForEach(others.prefix(count)) { p in
                Button(intent: SwitchProxyIntent(id: p.id, name: p.name)) {
                    HStack {
                        Text(p.name).font(.caption).lineLimit(1)
                        Spacer()
                        if let n = p.nowText { Text(n.replacingOccurrences(of: "Working · ", with: "")).font(.caption2).foregroundStyle(.secondary) }
                        if let s = p.score { scoreBadge(s, stale: p.stale) }
                    }
                }
                .buttonStyle(.plain)
            }
            Spacer(minLength: 0)
        }
    }

    private var nowText: String {
        if on, entry.tunnel.status == .connected { return entry.tunnel.latencyMs.map { "Now: Working · \(formatMs($0))" } ?? "Now: Working" }
        if on { return entry.tunnel.statusText }
        return current?.nowText.map { "Last: \($0)" } ?? "Not tested yet"
    }

    private var dotColor: Color {
        switch entry.tunnel.status {
        case .connected: return .green
        case .connecting: return .orange
        case .off: return .gray
        default: return .red
        }
    }

    private func scoreBadge(_ s: Int, stale: Bool) -> some View {
        Text("\(s)")
            .font(.caption.bold())
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background((s >= 80 ? Color.green : s >= 50 ? Color.orange : Color.red).opacity(0.18), in: Capsule())
            .foregroundStyle(s >= 80 ? Color.green : s >= 50 ? Color.orange : Color.red)
            .saturation(stale ? 0 : 1)
            .opacity(stale ? 0.55 : 1)
    }
}

/// Control Center / Lock Screen / Action button switch.
struct ConnectControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "ConnectControl", provider: ConnectValueProvider()) { isOn in
            ControlWidgetToggle("ProxyDeck", isOn: isOn, action: SetConnectedIntent()) { on in
                Label(on ? "Connected" : "Off", systemImage: on ? "network.badge.shield.half.filled" : "network")
            }
        }
        .displayName("ProxyDeck")
        .description("Turn the proxy on or off.")
    }
}

struct ConnectValueProvider: ControlValueProvider {
    var previewValue: Bool { false }

    func currentValue() async throws -> Bool {
        SharedStore.tunnelState.isOn
    }
}

extension SetConnectedIntent {
    init(value: Bool) {
        self.init()
        self.value = value
    }
}
