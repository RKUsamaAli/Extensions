import XCTest

/// Drives the real app in the Simulator against the test server (ci/hub.cjs) and the test
/// proxies (ci/fakes.mjs). The VPN itself can't run in the Simulator; everything else can.
/// Screenshots are kept in the test results.
final class ProxyDeckUITests: XCTestCase {
    static let hubURL = ProcessInfo.processInfo.environment["HUB_URL"] ?? ""
    var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        if Self.hubURL.isEmpty { throw XCTSkip("set HUB_URL (node ci/hub.cjs) to run the UI tests") }
        app = XCUIApplication()
        app.launchArguments = ["-UITests", "-reset"]
        app.launch()
    }

    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    private func type(_ id: String, _ text: String, secure: Bool = false) {
        let field = secure ? app.secureTextFields[id] : app.textFields[id]
        XCTAssertTrue(field.waitForExistence(timeout: 10), "\(id) is missing")
        field.tap()
        // Clear what is there (the server field starts with the default address, which can
        // equal the placeholder text).
        if let old = field.value as? String, !old.isEmpty {
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: old.count + 2))
        }
        field.typeText(text)
        if !secure { XCTAssertEqual(field.value as? String, text, "\(id) holds what was typed") }
    }

    private func signIn(password: String = "password-123") {
        type("signin.server", Self.hubURL)
        type("signin.username", "ali")
        type("signin.password", password, secure: true)
        shot("Sign in")
        app.buttons["signin.button"].tap()
    }

    private func wait(_ element: XCUIElement, label contains: String, timeout: TimeInterval = 20) -> Bool {
        let p = NSPredicate(format: "label CONTAINS %@", contains)
        return XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: p, object: element)], timeout: timeout) == .completed
    }

    func testWrongPasswordShowsAClearMessage() {
        signIn(password: "not-it")
        let err = app.staticTexts["signin.error"]
        XCTAssertTrue(err.waitForExistence(timeout: 15))
        XCTAssertEqual(err.label, "Wrong username or password.")
        shot("Wrong password")
    }

    func testSignInShowsProxiesAndTheSiteRules() {
        signIn()
        let row = app.descendants(matching: .any)["proxy.Fake HTTP"]
        XCTAssertTrue(row.waitForExistence(timeout: 20), "the proxy list didn't load")
        for name in ["Fake SOCKS5", "Fake SOCKS4", "Wrong password"] {
            XCTAssertTrue(app.descendants(matching: .any)["proxy.\(name)"].exists, "\(name) is missing")
        }
        XCTAssertEqual(app.staticTexts["home.rules"].label, "Only 2 sites use the proxy")
        shot("Proxies")
    }

    func testTestAllScoresWorkingAndFailingProxies() {
        signIn()
        let good = app.descendants(matching: .any)["proxy.Fake SOCKS5"]
        let bad = app.descendants(matching: .any)["proxy.Wrong password"]
        XCTAssertTrue(good.waitForExistence(timeout: 20))
        XCTAssertTrue(bad.label.contains("Not tested yet"), bad.label)
        app.buttons["home.testAll"].tap()
        XCTAssertTrue(wait(good, label: "now "), "Fake SOCKS5 never got a result: \(good.label)")
        XCTAssertTrue(wait(bad, label: "now Failed"), "Wrong password should fail: \(bad.label)")
        shot("After Test all")
        // Pull to refresh: the results came back from the server.
        app.swipeDown()
        XCTAssertTrue(wait(good, label: "7 days 100%"), good.label)
    }

    func testCheckNowAndNewIp() {
        signIn()
        let row = app.descendants(matching: .any)["proxy.Fake HTTP"]
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        XCTAssertTrue(wait(app.staticTexts["connect.proxy"], label: "Fake HTTP"))
        app.buttons["connect.check"].tap()
        let ip = app.staticTexts["connect.ip"]
        XCTAssertTrue(ip.waitForExistence(timeout: 20))
        XCTAssertTrue(wait(ip, label: "203.0.113.1"), "session 1: \(ip.label)")
        app.buttons["connect.newip"].tap()
        app.buttons["connect.check"].tap()
        XCTAssertTrue(wait(ip, label: "203.0.113.2"), "New IP moves to session 2: \(ip.label)")
        shot("New IP")
    }

    func testConnectExplainsWhyItCantStartHere() {
        signIn()
        XCTAssertTrue(app.descendants(matching: .any)["proxy.Fake HTTP"].waitForExistence(timeout: 20))
        app.descendants(matching: .any)["proxy.Fake HTTP"].tap()
        let toggle = app.switches["connect.toggle"]
        XCTAssertTrue(toggle.waitForExistence(timeout: 10))
        toggle.tap()
        // The Simulator has no VPN: the app must show a message, not hang or crash.
        let msg = app.staticTexts["home.message"]
        XCTAssertTrue(msg.waitForExistence(timeout: 20))
        XCTAssertTrue(msg.label.contains("can't run in the Simulator"), msg.label)
        shot("Connect in the Simulator")
    }

    func testSignOutReturnsToSignIn() {
        signIn()
        XCTAssertTrue(app.descendants(matching: .any)["proxy.Fake HTTP"].waitForExistence(timeout: 20))
        app.buttons["home.settings"].tap()
        let out = app.buttons["settings.signout"]
        XCTAssertTrue(out.waitForExistence(timeout: 10))
        shot("Settings")
        out.tap()
        // Confirm in the dialog.
        let inDialog = NSPredicate(format: "label == 'Sign out' AND identifier != 'settings.signout'")
        let confirm = app.buttons.matching(inDialog).firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 10), "the confirmation didn't appear")
        shot("Confirm sign out")
        confirm.tap()
        XCTAssertTrue(app.buttons["signin.button"].waitForExistence(timeout: 15))
    }
}
