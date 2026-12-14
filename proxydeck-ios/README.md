# ProxyDeck for iPhone and iPad

Native iOS app for ProxyDeck. It signs in to your OrbitHub server, lists your proxies with the same
score, "Now" status and IP reputation as the browser extension, and routes the phone's traffic
through the chosen proxy.

## What it does

- **Connect / disconnect** with one toggle. iOS shows it as a VPN (the key icon in the status bar).
- **All sites, or only the sites you choose.** The mode comes from OrbitHub
  (Settings → "Which sites use the proxy"). In "only these sites" mode every other site uses the
  normal internet connection.
- **Switch proxy, get a new IP, test proxies**, with the same score, Now status and freshness as the extension.
- **Home Screen widget** (small, medium, large) with Connect, New IP and quick switching.
- **Control Center / Lock Screen control** for connect and disconnect (iOS 18).
- **Live Activity** on the Lock Screen and in the Dynamic Island, showing the proxy, exit IP and
  Now status, with New IP and Disconnect buttons.
- **Siri and Shortcuts:** "Connect ProxyDeck", "Disconnect ProxyDeck", "New IP in ProxyDeck",
  "Switch proxy in ProxyDeck".
- **Notifications** when the proxy stops working or refuses the login.
- Every connection check and test is reported back to OrbitHub, the same way the extension does.

iOS doesn't allow buttons that float over other apps. The widget, the Control Center control and
the Live Activity cover that need.

## How it works

The app includes a Network Extension (`PacketTunnel`). It doesn't capture IP packets. It sets the
system HTTP/HTTPS proxy to a small local proxy at `127.0.0.1:9178`, which runs inside the extension.
That local proxy forwards each connection to your real proxy and adds the username and password.
Supported proxy types: HTTP, HTTPS, SOCKS5 (with a login) and SOCKS4.

- "All sites" mode: every host goes through the proxy except the bypass list and your OrbitHub server.
- "Only these sites" mode: only the listed sites (and their subdomains) go through the proxy, plus the
  IP-check hosts, so the app can show the exit IP.

Apps that ignore the system proxy setting (some games, apps that open raw sockets) connect directly.
Safari, WebKit views and almost every app built on `URLSession` respect it.

## Folder layout

| Folder | Target | Contents |
| --- | --- | --- |
| `App/` | ProxyDeck (app) | SwiftUI screens, hub API client, VPN control, Live Activity, Siri phrases |
| `PacketTunnel/` | PacketTunnel (extension) | Local proxy server, tunnel lifecycle, periodic checks |
| `Widgets/` | ProxyDeckWidgets (extension) | Home widget, Control Center control, Live Activity UI |
| `Shared/` | all three | Models, scoring, username sessions, keychain, App Group storage, upstream proxy protocols |
| `Intents/` | app + widgets | App Intents (connect, disconnect, new IP, switch) and the Live Activity attributes |
| `Config/` | all | `Base.xcconfig`: bundle ids, team, default server, version |

The Xcode project is generated from `project.yml` with XcodeGen, so the repository holds no `.xcodeproj`.

## What you need

- A Mac with **Xcode 16** or newer.
- An **Apple Developer Program** membership (paid, $99/year). A Network Extension can't run with a
  free account.
- An iPhone or iPad on **iOS 18** or newer. A VPN can't be tested in the Simulator; the app builds
  and opens there, but connecting does nothing.

## Set up and run

1. Install XcodeGen:
   ```bash
   brew install xcodegen
   ```
2. Create `proxydeck-ios/Config/Local.xcconfig` (git-ignored) with your values:
   ```
   DEVELOPMENT_TEAM = ABCDE12345
   BUNDLE_PREFIX = com.yourcompany.proxydeck
   DEFAULT_SERVER = https:/$()/hub.yourdomain.com
   ```
   `DEVELOPMENT_TEAM` is your 10-character Team ID (developer.apple.com → Account → Membership).
   `DEFAULT_SERVER` is the OrbitHub address pre-filled on the sign-in screen. Write `https:/$()/`
   for `https://`, because `//` starts a comment in xcconfig files.
3. Generate the project and open it:
   ```bash
   cd proxydeck-ios && xcodegen generate && open ProxyDeck.xcodeproj
   ```
4. In Xcode, select the **ProxyDeck** target → *Signing & Capabilities*. With automatic signing,
   Xcode registers the three bundle ids, the App Group `group.<BUNDLE_PREFIX>` and the
   Network Extension capability. If it reports a missing capability, open developer.apple.com →
   Identifiers. On each of the three ids, turn on **App Groups** (with the same group). On the app id and
   the `.tunnel` id, also turn on **Network Extensions**.
5. Connect your iPhone, pick it as the run destination, and press Run.
6. On first connect, iOS asks to **Add VPN Configurations**. Tap Allow. That is a one-time prompt.

Run `xcodegen generate` again whenever files are added or removed.

## Release to TestFlight / App Store

1. Bump `CURRENT_PROJECT_VERSION` (every upload) and `MARKETING_VERSION` (every release) in
   `Config/Base.xcconfig`.
2. Xcode → Product → Archive → Distribute App → App Store Connect.
3. App Review: apps that use a Network Extension must say so in the review notes. Explain that the
   app routes the user's own traffic through proxies they own on their OrbitHub server, and give
   the reviewer a demo login.

## Server settings that affect the app

- **OrbitHub → Settings → ProxyDeck → Minimum iPhone app version.** The app reports its version as
  `1.0.0+ios`, and the server compares it with this setting only (not the extension's minimum).
  Leave it blank to allow any version.
- **Settings → Which sites use the proxy.** Choose "All sites" or "Only these sites". The app picks up a
  change on its next refresh (on opening, or within a few minutes while it is open) and applies it
  to a running connection without disconnecting.
- **Bypass list.** These hosts always connect directly.

## Things to check on a real device

These can't be checked without real hardware:

- With "Only these sites" on, a listed site shows the proxy IP and an unlisted site shows your own IP
  (open each in Safari, for example an IP-check page).
- The widget and Control Center buttons connect and disconnect while the app is closed.
- The Live Activity's New IP and Disconnect buttons work from the Lock Screen.
- A wrong proxy password shows "Proxy refused the login" and sends one notification, not repeated ones.
- With Airplane Mode on, the app says "No internet connection" and doesn't record a proxy failure.

## Tests

Everything runs on GitHub's Macs on every push that touches the app, the extension's core
code or OrbitHub (`.github/workflows/proxydeck-ios.yml`):

| Suite | What it checks |
| --- | --- |
| Same as the extension (`Tests/Unit/ParityTests.swift`) | Score, "Now" status, usernames and sessions, which sites use the proxy, IP parsing, names, IP reputation: compared with answers produced by the extension's own TypeScript (`ci/fixtures.mjs` → `Tests/Fixtures/parity.json`). A change on one side only fails the build. |
| Logic (`Tests/Unit/LogicTests.swift`) | Server data decoding, tunnel settings, iOS routing lists, error texts, the local proxy's request parsing, the shared store and keychain. |
| Proxies (`Tests/Integration/ProxyIntegrationTests.swift`) | Real traffic through the app's proxy code to test proxies (`ci/fakes.mjs`): HTTP, SOCKS5, SOCKS4; wrong login, dead proxy, refused site; the tunnel's local proxy in "all sites" and "only these sites" mode; switching proxy; 20 connections at once. |
| Server (`Tests/Integration/HubIntegrationTests.swift`) | Sign-in, rules, proxies, sending checks and logs, token renewal, sign-out, wrong password, no access, server down — against a real OrbitHub (`ci/hub.cjs`). |
| App (`Tests/UI/ProxyDeckUITests.swift`) | The app in the Simulator: sign in, proxy list, Test all, Check now, New IP, settings, sign out. Screenshots are saved with each run (Actions → the run → Artifacts). |

What only a real iPhone can show: the VPN switching on, iOS sending Safari's traffic to the
local proxy, widgets and Control Center while the app is closed, and the Live Activity.

Run the tests on your Mac:

```bash
cd orbithub && npm ci && cd ../proxydeck-ios
node ci/fakes.mjs &
node ci/hub.cjs &
xcodegen generate
TEST_RUNNER_HUB_URL=http://127.0.0.1:47123 xcodebuild test -project ProxyDeck.xcodeproj -scheme ProxyDeck -destination 'platform=iOS Simulator,name=iPhone 16'
```

After changing the extension's score, username or routing code, run `node ci/fixtures.mjs`
(after `npm ci` in `proxydeck/`) and commit `Tests/Fixtures/parity.json`.
