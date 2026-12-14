import Foundation

/// Username templates: {session}, {country}, {city} (same rules as the extension).
enum Username {
    struct TokenError: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    private static let known: Set<String> = ["session", "country", "city"]
    private static let pattern = try! NSRegularExpression(pattern: "\\{([a-z]+)\\}")

    static func tokens(_ template: String) -> [String] {
        let ns = template as NSString
        return pattern.matches(in: template, range: NSRange(location: 0, length: ns.length)).map { ns.substring(with: $0.range(at: 1)) }
    }

    static func usesSession(_ template: String) -> Bool { tokens(template).contains("session") }

    /// Fills the template. Throws on unknown or empty tokens, so a bad username never reaches the proxy.
    static func render(_ template: String, session: Int?, country: String, city: String) throws -> String {
        var out = ""
        let ns = template as NSString
        var last = 0
        for m in pattern.matches(in: template, range: NSRange(location: 0, length: ns.length)) {
            out += ns.substring(with: NSRange(location: last, length: m.range.location - last))
            let name = ns.substring(with: m.range(at: 1))
            guard known.contains(name) else { throw TokenError(message: "Unknown token {\(name)}") }
            let raw: String
            switch name {
            case "session": raw = session.map(String.init) ?? ""
            case "country": raw = country
            default: raw = city
            }
            let value = raw.trimmingCharacters(in: .whitespaces)
            guard !value.isEmpty else { throw TokenError(message: "Token {\(name)} has no value") }
            out += value
            last = m.range.location + m.range.length
        }
        out += ns.substring(from: last)
        return out
    }

    /// Next session id inside [start, end], wrapping at the end.
    static func nextSession(_ current: Int?, start: Int, end: Int) -> Int {
        guard end >= start else { return start }
        guard let current, current >= start, current < end else { return start }
        return current + 1
    }
}
