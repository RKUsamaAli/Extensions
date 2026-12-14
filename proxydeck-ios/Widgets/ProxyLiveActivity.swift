import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

/// Lock Screen banner and Dynamic Island while connected.
struct ProxyLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: ProxyActivityAttributes.self) { context in
            LockScreenView(state: context.state)
                .padding()
                .activityBackgroundTint(Color(.systemBackground).opacity(0.85))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label(context.state.proxyName, systemImage: "network.badge.shield.half.filled").font(.caption).lineLimit(1)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Text(context.state.exitIp ?? "").font(.caption2.monospaced())
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Buttons(state: context.state)
                }
            } compactLeading: {
                Image(systemName: "network.badge.shield.half.filled").foregroundStyle(context.state.connected ? Color.green : Color.orange)
            } compactTrailing: {
                Text(context.state.connected ? "On" : "…").font(.caption2)
            } minimal: {
                Image(systemName: "network.badge.shield.half.filled").foregroundStyle(context.state.connected ? Color.green : Color.orange)
            }
        }
    }
}

private struct LockScreenView: View {
    let state: ProxyActivityAttributes.ContentState

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Circle().fill(state.connected ? Color.green : .orange).frame(width: 8, height: 8)
                Text(state.proxyName).font(.headline).lineLimit(1)
                Spacer()
                Text(state.exitIp ?? "").font(.caption.monospaced()).foregroundStyle(.secondary)
            }
            Text(state.connected ? (state.nowText ?? state.statusText) : state.statusText)
                .font(.caption)
                .foregroundStyle(.secondary)
            Buttons(state: state)
        }
    }
}

private struct Buttons: View {
    let state: ProxyActivityAttributes.ContentState

    var body: some View {
        HStack {
            if state.canNewIP {
                Button(intent: NewIPIntent()) { Label("New IP", systemImage: "arrow.triangle.2.circlepath") }
                    .tint(.blue)
            }
            Button(intent: DisconnectIntent()) { Label("Disconnect", systemImage: "power") }
                .tint(.gray)
        }
        .font(.caption.bold())
    }
}
