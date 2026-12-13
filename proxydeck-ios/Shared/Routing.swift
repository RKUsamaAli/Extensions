import Foundation

/// Which sites go through the proxy. Same rules as the extension:
///  - hosts in `direct` (the OrbitHub server) and in the bypass list never do;
///  - "only these sites" mode: only the listed sites (and their subdomains) and the IP-check
///    services do; everything else connects directly;
///  - otherwise every public site does.
/// iOS's own proxy settings match by plain suffix ("example.com" would also catch
/// "badexample.com"), so they are only a first filter; the local proxy asks `usesProxy`
/// for every connection and opens the rest directly.
struct RoutingPolicy: Hashable, Codable {
    var only: [String]
    var skip: [String]

    init(rules: RoutingRules, direct: [String]) {
        only = rules.only.isEmpty ? [] : Self.clean(rules.only) + AppConfig.ipCheckHosts
        skip = Self.clean(direct + rules.bypass)
    }

    static func clean(_ list: [String]) -> [String] {
        var seen = Set<String>()
        return list.compactMap { raw in
            var h = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if h.hasPrefix("*.") { h.removeFirst(2) }
            while h.hasSuffix(".") { h.removeLast() }
            guard !h.isEmpty, seen.insert(h).inserted else { return nil }
            return h
        }
    }

    /// `host` is `domain` or one of its subdomains.
    static func matches(_ host: String, _ domain: String) -> Bool {
        host == domain || host.hasSuffix("." + domain)
    }

    static func isLocal(_ host: String) -> Bool {
        let h = host.lowercased()
        if h == "localhost" || !h.contains(".") && !h.contains(":") || h.hasSuffix(".local") { return true }
        if h == "::1" || h.hasPrefix("fe80:") { return true }
        let p = h.split(separator: ".").compactMap { Int($0) }
        guard p.count == 4, h.allSatisfy({ $0.isNumber || $0 == "." }) else { return false }
        return p[0] == 127 || p[0] == 10 || (p[0] == 172 && (16...31).contains(p[1])) || (p[0] == 192 && p[1] == 168) || (p[0] == 169 && p[1] == 254)
    }

    func usesProxy(_ host: String) -> Bool {
        var h = host.lowercased()
        if h.hasPrefix("[") && h.hasSuffix("]") { h = String(h.dropFirst().dropLast()) }
        while h.hasSuffix(".") { h.removeLast() }
        if Self.isLocal(h) { return false }
        if skip.contains(where: { Self.matches(h, $0) }) { return false }
        if !only.isEmpty { return only.contains(where: { Self.matches(h, $0) }) }
        return true
    }

    /// iOS proxy settings: domains sent to the local proxy ([""] = all).
    var matchDomains: [String] { only.isEmpty ? [""] : only }

    /// iOS proxy settings: hosts that never reach the local proxy.
    var exceptionList: [String] {
        var out = ["localhost", "*.local", "127.0.0.1", "captive.apple.com"]
        for h in skip {
            out.append(h)
            out.append("*.\(h)")
        }
        return out
    }
}

extension TunnelConfig {
    var policy: RoutingPolicy { RoutingPolicy(rules: rules, direct: direct) }

    /// Builds the tunnel settings for a proxy: the username filled in, the rules, and the
    /// server host (always direct).
    static func make(_ p: ProxyProfile, session: Int?, rules: RoutingRules, apiBase: String) throws -> TunnelConfig {
        let username = try Username.render(p.usernameTemplate, session: session, country: p.country, city: p.city)
        let serverHost = URL(string: apiBase)?.host
        return TunnelConfig(
            profileId: p.id,
            profileName: p.displayName,
            upstream: UpstreamProxy(scheme: p.scheme, host: p.host, port: p.port, username: username, password: p.password),
            rules: rules,
            direct: [serverHost].compactMap { $0 }
        )
    }
}

extension Username {
    /// The session to use for a proxy: the saved one if it is inside the range, else the first.
    static func currentSession(_ saved: Int?, start: Int, end: Int) -> Int {
        guard let saved, saved >= start, saved <= end else { return start }
        return saved
    }
}
