import SwiftUI

struct HomeView: View {
    @EnvironmentObject var model: AppModel
    @EnvironmentObject var vpn: VPNController
    @State private var search = ""
    @State private var details: ProxyProfile?
    @State private var showSettings = false

    private var shown: [ProxyProfile] {
        let q = search.trimmingCharacters(in: .whitespaces).lowercased()
        guard !q.isEmpty else { return model.sortedProfiles }
        return model.sortedProfiles.filter { p in
            [p.displayName, p.host, p.country, p.city, model.score(p).lastIp ?? ""].contains { $0.lowercased().contains(q) }
        }
    }

    var body: some View {
        NavigationStack {
            List {
                Section { ConnectCard() }
                if let m = model.message {
                    Section {
                        Label(m, systemImage: "exclamationmark.triangle.fill")
                            .foregroundStyle(.orange)
                            .font(.subheadline)
                            .accessibilityIdentifier("home.message")
                    }
                }
                Section {
                    if model.profiles.isEmpty {
                        Text(model.loading ? "Loading…" : "No proxies yet. Ask your admin to add one for you.")
                            .foregroundStyle(.secondary)
                    }
                    ForEach(shown) { p in
                        ProxyRow(profile: p)
                            .contentShape(Rectangle())
                            .accessibilityElement(children: .combine)
                            .accessibilityIdentifier("proxy.\(p.displayName)")
                            .onTapGesture { Task { await model.select(p) } }
                            .swipeActions(edge: .trailing) {
                                Button("Test") { Task { await model.test([p]) } }.tint(.blue)
                                Button("Details") { details = p }.tint(.gray)
                            }
                            .contextMenu {
                                Button("Use this proxy", systemImage: "checkmark.circle") { Task { await model.select(p) } }
                                Button("Test", systemImage: "speedometer") { Task { await model.test([p]) } }
                                Button("Details", systemImage: "info.circle") { details = p }
                            }
                    }
                } header: {
                    HStack {
                        Text("Proxies")
                        Spacer()
                        Text(model.rules.summary).textCase(nil).accessibilityIdentifier("home.rules")
                    }
                } footer: {
                    Text("Tap a proxy to use it. Swipe left to test it. Scores use the current exit IP's checks from the last 24 h; grey = not checked recently.")
                }
            }
            .searchable(text: $search, prompt: "Search name, country, IP")
            .refreshable { await model.refresh(force: true) }
            .navigationTitle(AppConfig.brand)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Test all") { Task { await model.test(model.profiles) } }
                        .disabled(model.profiles.isEmpty || !model.testing.isEmpty)
                        .accessibilityIdentifier("home.testAll")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showSettings = true } label: { Image(systemName: "gearshape") }
                        .accessibilityLabel("Settings")
                        .accessibilityIdentifier("home.settings")
                }
            }
            .sheet(item: $details) { p in ProxyDetailView(profile: p) }
            .sheet(isPresented: $showSettings) { SettingsView() }
        }
    }
}

/// On/off switch, the proxy in use, its status "now", exit IP and reputation.
struct ConnectCard: View {
    @EnvironmentObject var model: AppModel
    @EnvironmentObject var vpn: VPNController

    var body: some View {
        let p = model.selected
        let s = p.map(model.score)
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 12) {
                if let s { ScoreRing(score: s, size: 52) }
                VStack(alignment: .leading, spacing: 4) {
                    Text(p?.displayName ?? "No proxy selected").font(.headline)
                        .accessibilityIdentifier("connect.proxy")
                    HStack(spacing: 6) {
                        StatusDot(state: model.tunnel)
                        Text(vpn.isOn ? model.tunnel.statusText : "Off").font(.subheadline).foregroundStyle(.secondary)
                    }
                }
                Spacer()
                Toggle("", isOn: Binding(get: { vpn.isOn }, set: { _ in Task { await model.toggle() } }))
                    .labelsHidden()
                    .accessibilityIdentifier("connect.toggle")
                    .disabled(p == nil)
            }
            if vpn.isOn || s?.lastChecked != nil {
                VStack(alignment: .leading, spacing: 6) {
                    if let now = nowLine(s) {
                        HStack(spacing: 6) {
                            Text("Now").foregroundStyle(.secondary)
                            Text(now.text).foregroundStyle(now.ok ? Color.green : Color.red).bold()
                            Text(now.ago).foregroundStyle(.secondary)
                        }
                        .font(.subheadline)
                    }
                    HStack(spacing: 6) {
                        if let ip = (vpn.isOn ? model.tunnel.exitIp : nil) ?? s?.lastIp {
                            Text("IP \(ip)").font(.subheadline.monospaced())
                                .accessibilityIdentifier("connect.ip")
                        }
                        if let p, let rep = model.reputation(p) { Pill(text: rep.short, color: rep.tone.color) }
                    }
                    if let s, s.stale { Text("Not checked recently").font(.caption).foregroundStyle(.orange) }
                }
            }
            HStack {
                if p?.usesSession == true {
                    Button { Task { await model.newIP() } } label: { Label("New IP", systemImage: "arrow.triangle.2.circlepath") }
                        .buttonStyle(.bordered)
                        .accessibilityIdentifier("connect.newip")
                }
                Button { Task { await model.checkNow() } } label: { Label("Check now", systemImage: "speedometer") }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("connect.check")
                    .disabled(p == nil)
            }
        }
        .padding(.vertical, 6)
    }

    /// The latest check alone: how the proxy does right now.
    private func nowLine(_ s: Score?) -> (text: String, ok: Bool, ago: String)? {
        let t = model.tunnel
        if vpn.isOn, let checked = t.checkedAt, t.profileId == model.selected?.id {
            let ok = t.status == .connected
            let text = ok ? (t.latencyMs.map { "Working · \(formatMs($0))" } ?? "Working") : t.statusText
            return (text, ok, formatAgo(checked))
        }
        guard let s, let text = s.nowText else { return nil }
        return (text, s.lastOk == true, formatAgo(s.lastChecked))
    }
}

struct ProxyRow: View {
    @EnvironmentObject var model: AppModel
    @EnvironmentObject var vpn: VPNController
    let profile: ProxyProfile

    var body: some View {
        let s = model.score(profile)
        let selected = profile.id == model.selected?.id
        HStack(spacing: 12) {
            ScoreRing(score: s, size: 40)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(profile.displayName).font(.body.weight(selected ? .semibold : .regular)).lineLimit(1)
                    if selected { Pill(text: vpn.isOn ? "In use" : "Selected", color: vpn.isOn ? Color.green : Color.secondary) }
                }
                Text(meta(s)).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                if s.stale { Text("Not checked recently").font(.caption2).foregroundStyle(.orange) }
            }
            Spacer()
            if model.testing.contains(profile.id) {
                ProgressView()
            } else if let rep = model.reputation(profile), rep.tone != .ok {
                Pill(text: rep.short, color: rep.tone.color)
            }
        }
        .padding(.vertical, 2)
    }

    private func meta(_ s: Score) -> String {
        guard s.lastChecked != nil else { return [profile.place, "Not tested yet"].filter { !$0.isEmpty }.joined(separator: " · ") }
        return [
            profile.place,
            s.nowText.map { "now \($0.replacingOccurrences(of: "Working · ", with: ""))" } ?? "",
            s.weekTotal > 0 ? "7 days \(Int((Double(s.weekOk) / Double(s.weekTotal) * 100).rounded()))%" : "",
            formatAgo(s.lastChecked),
        ].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}
