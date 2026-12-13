import SwiftUI

struct ProxyDetailView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let profile: ProxyProfile

    var body: some View {
        let s = model.score(profile)
        let results = model.stats[profile.id]?.results ?? []
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 14) {
                        ScoreRing(score: s, size: 60)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(s.value == nil ? "Not tested yet" : s.stale ? "Not checked recently · \(s.value!)/100" : "Score now · \(s.value!)/100")
                                .font(.headline)
                            if let now = s.nowText {
                                Text("Now: \(now) · \(formatAgo(s.lastChecked))").font(.subheadline).foregroundStyle(s.lastOk == true ? Color.green : Color.red)
                            }
                        }
                    }
                }
                Section("Numbers") {
                    row("This IP, last 24 h", s.samples > 0 ? "\(Int(((s.reliability ?? 0) * 100).rounded()))% (\(s.okCount)/\(s.samples))" : "–")
                    row("Reliability (7 days)", s.weekText ?? "–")
                    row("Median speed", formatMs(s.medianMs))
                    row("Exit IP", s.lastIp.map { ip in ip + (s.ipSince.map { " · since \(formatAgo($0))" } ?? "") } ?? "–")
                    if let rep = model.reputation(profile) {
                        HStack {
                            Text("IP reputation").foregroundStyle(.secondary)
                            Spacer()
                            Pill(text: rep.text, color: rep.tone.color)
                        }
                    }
                }
                Section("Proxy") {
                    row("Server", "\(profile.scheme.rawValue.uppercased()) \(profile.host):\(profile.port)")
                    row("Username", profile.usernameTemplate)
                    if profile.usesSession { row("Sessions", "\(profile.sessionStart)–\(profile.sessionEnd)") }
                    if !profile.place.isEmpty { row("Location", profile.place) }
                    if let owner = profile.ownerName, profile.ownerId != model.user?.id { row("Shared by", owner) }
                }
                Section {
                    Button("Use this proxy") { Task { await model.select(profile); dismiss() } }
                    Button("Test now") { Task { await model.test([profile]) } }
                        .disabled(model.testing.contains(profile.id))
                }
                Section("Recent checks") {
                    if results.isEmpty { Text("No checks yet. Tap Test now.").foregroundStyle(.secondary) }
                    ForEach(Array(results.suffix(20).reversed().enumerated()), id: \.offset) { _, r in
                        HStack {
                            Image(systemName: r.ok ? "checkmark.circle.fill" : "xmark.circle.fill").foregroundStyle(r.ok ? Color.green : Color.red)
                            VStack(alignment: .leading) {
                                Text(r.ok ? [r.ms.map(formatMs) ?? "", r.ip ?? ""].filter { !$0.isEmpty }.joined(separator: " · ") : (r.error ?? "Failed"))
                                    .font(.subheadline)
                                Text("\(formatAgo(r.t)) · \(r.source)").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                Section {
                    Text("Score now: only the current exit IP's checks from the 24 h before the latest check (a rotating proxy's old IPs don't count; a check 6 h older counts half). 70 points for how often it works, 30 for speed, minus 15 if the latest check failed. Reliability (7 days) counts every check of every IP.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            .navigationTitle(profile.displayName)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }

    private func row(_ k: String, _ v: String) -> some View {
        HStack {
            Text(k).foregroundStyle(.secondary)
            Spacer()
            Text(v).multilineTextAlignment(.trailing)
        }
    }
}
