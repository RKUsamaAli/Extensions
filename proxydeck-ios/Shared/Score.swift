import Foundation

/// Proxy score, the same formula as the server, the panel and the extensions:
/// - "now" score: only the current exit IP's checks from the 24 h before the latest check
///   (a rotating proxy keeps its name but gets new IPs; the old IP's failures don't count),
///   newer checks counting more (a check 6 h older counts half);
/// - 70 points for how often it worked, 30 for speed (300 ms = full, 3 s = none),
///   minus 15 if the latest check failed.
struct Score: Hashable {
    var value: Int?
    var reliability: Double?
    var medianMs: Int?
    var samples: Int
    var okCount: Int
    var lastIp: String?
    var lastChecked: Double?
    var lastOk: Bool?
    /// Response time of the latest check if it worked: how the proxy does right now.
    var lastMs: Int?
    /// The latest check is over 24 h old: show the score greyed out.
    var stale: Bool
    var ipSince: Double?
    /// Checks that worked in the last 7 days, all IPs.
    var weekOk: Int
    var weekTotal: Int

    enum Band { case good, fair, poor, none }

    var band: Band {
        guard let value else { return .none }
        return value >= 80 ? .good : value >= 50 ? .fair : .poor
    }

    /// "Working · 400 ms", "Working", "Failed", or nil when never checked.
    var nowText: String? {
        guard let lastOk else { return nil }
        if !lastOk { return "Failed" }
        return lastMs.map { "Working · \(formatMs($0))" } ?? "Working"
    }

    var weekText: String? {
        weekTotal > 0 ? "\(Int((Double(weekOk) / Double(weekTotal) * 100).rounded()))% (\(weekOk)/\(weekTotal))" : nil
    }
}

enum Scoring {
    static let fastMs = 300.0
    static let slowMs = 3000.0
    static let hour = 3_600_000.0
    static let nowWindow = 24 * hour
    static let halfLife = 6 * hour
    static let staleAfter = 24 * hour
    static let week = 7 * 24 * hour

    /// The latest run of checks of the current exit IP (failures carry no IP and stay with the run they follow).
    static func currentIpRun(_ all: [CheckResult], lastIp: String?) -> [CheckResult] {
        guard let lastIp else { return all }
        var i = all.count - 1
        while i >= 0 && !(all[i].ok && all[i].ip != nil && all[i].ip != lastIp) { i -= 1 }
        let run = Array(all[(i + 1)...])
        // Failures before the first check of this IP happened while the IP was changing.
        if let first = run.firstIndex(where: { $0.ok && $0.ip == lastIp }), first > 0 { return Array(run[first...]) }
        return run
    }

    static func score(_ all: [CheckResult], now: Double = Date().ms) -> Score {
        let lastIp = all.last(where: { $0.ok && $0.ip != nil })?.ip
        let weekRows = all.filter { now - $0.t <= week }
        let weekOk = weekRows.filter(\.ok).count
        guard let last = all.last else {
            return Score(value: nil, reliability: nil, medianMs: nil, samples: 0, okCount: 0, lastIp: lastIp, lastChecked: nil,
                         lastOk: nil, lastMs: nil, stale: false, ipSince: nil, weekOk: weekOk, weekTotal: weekRows.count)
        }
        let run = currentIpRun(all, lastIp: lastIp).filter { last.t - $0.t <= nowWindow }
        var wSum = 0.0, wOk = 0.0
        for r in run {
            let w = pow(0.5, (last.t - r.t) / halfLife)
            wSum += w
            if r.ok { wOk += w }
        }
        let reliability = wSum > 0 ? wOk / wSum : 0
        let okMs = run.filter { $0.ok }.compactMap(\.ms).sorted()
        var medianMs: Int?
        if !okMs.isEmpty {
            let mid = okMs.count / 2
            medianMs = okMs.count % 2 == 1 ? okMs[mid] : Int((Double(okMs[mid - 1] + okMs[mid]) / 2).rounded())
        }
        let speed = medianMs.map { min(1, max(0, (slowMs - Double($0)) / (slowMs - fastMs))) } ?? 0
        var value = reliability * 70 + speed * 30
        if !last.ok { value -= 15 }
        return Score(
            value: Int(min(100, max(0, value)).rounded()),
            reliability: reliability,
            medianMs: medianMs,
            samples: run.count,
            okCount: run.filter(\.ok).count,
            lastIp: lastIp,
            lastChecked: last.t,
            lastOk: last.ok,
            lastMs: last.ok ? last.ms : nil,
            stale: now - last.t > staleAfter,
            ipSince: lastIp != nil && !run.isEmpty ? run[0].t : nil,
            weekOk: weekOk,
            weekTotal: weekRows.count
        )
    }
}

/// IP reputation -> a short label and a tone (same rules as the panel).
struct ReputationLabel: Hashable {
    enum Tone { case ok, warn, bad }
    var text: String
    var short: String
    var tone: Tone

    init?(_ rep: IpReputation?) {
        guard let rep else { return nil }
        let flags = rep.flags
        let names = ["proxy": "Known proxy", "vpn": "VPN", "tor": "Tor", "compromised": "Compromised", "scraper": "Scraper", "hosting": "Datacenter", "anonymous": "Anonymous"]
        if let r = rep.risk, r >= 67 || flags.contains(where: { ["proxy", "tor", "compromised", "scraper"].contains($0) }) {
            tone = .bad
        } else if flags.contains(where: { ["proxy", "tor", "compromised", "scraper"].contains($0) }) {
            tone = .bad
        } else if (rep.risk ?? 0) >= 34 || flags.contains(where: { ["vpn", "hosting", "anonymous"].contains($0) }) {
            tone = .warn
        } else {
            tone = .ok
        }
        var parts: [String] = []
        if let r = rep.risk { parts.append("Risk \(r)") }
        parts += flags.filter { $0 != "anonymous" }.map { names[$0] ?? $0 }
        if let t = rep.type, !t.isEmpty, !flags.contains("hosting") { parts.append(t) }
        text = parts.isEmpty ? "No flags" : parts.joined(separator: " · ")
        short = parts.first ?? "No flags"
    }
}
