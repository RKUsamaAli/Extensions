import ActivityKit
import Foundation

/// Lock Screen / Dynamic Island while connected.
struct ProxyActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var proxyName: String
        var statusText: String
        var connected: Bool
        var exitIp: String?
        var nowText: String?
        var canNewIP: Bool
    }
}
