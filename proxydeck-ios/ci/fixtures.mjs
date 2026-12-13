// Writes Tests/Fixtures/parity.json: inputs and the ProxyDeck extension's own answers
// (score, username, routing, IP parsing, names, reputation). The Swift tests check that the
// iPhone app gives the same answers, so the app and the extension can't drift apart.
//
//   node ci/fixtures.mjs           (needs `npm ci` in ../proxydeck)
//   node ci/fixtures.mjs --check   fails when parity.json is out of date
import { build } from "../../proxydeck/node_modules/esbuild/lib/main.js";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "..", "..", "proxydeck", "src", "core");
const out = join(mkdtempSync(join(tmpdir(), "pd-fixtures-")), "core.mjs");
await build({
  stdin: {
    contents: ["score", "username", "pac", "bypass", "health", "profile", "reputation"].map((m) => `export * from "./${m}";`).join("\n"),
    resolveDir: src,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "node",
  outfile: out,
  logLevel: "silent",
});
const core = await import(pathToFileURL(out).href);

// ---------- score ----------
const H = 3_600_000;
const NOW = Date.UTC(2026, 5, 1, 12);
const ok = (hAgo, ms, ip) => ({ t: NOW - hAgo * H, ok: true, ms, ip, source: "test" });
const bad = (hAgo) => ({ t: NOW - hAgo * H, ok: false, ms: null, ip: null, source: "use" });
const histories = {
  empty: [],
  oneFast: [ok(0.1, 120, "1.1.1.1")],
  oneSlow: [ok(0.1, 2500, "1.1.1.1")],
  oneFailed: [bad(0.1)],
  mixed: [ok(10, 400, "1.1.1.1"), bad(8), ok(5, 600, "1.1.1.1"), ok(1, 300, "1.1.1.1"), bad(0.5)],
  newIpForgetsOldFailures: [bad(3), bad(2.5), ok(2, 900, "1.1.1.1"), bad(1.5), ok(1, 350, "2.2.2.2"), ok(0.2, 320, "2.2.2.2")],
  failuresWhileIpChanging: [ok(5, 500, "1.1.1.1"), bad(4), bad(3), ok(2, 500, "2.2.2.2")],
  old: [ok(30, 200, "1.1.1.1"), ok(26, 220, "1.1.1.1")],
  outsideWindow: [ok(40, 3000, "1.1.1.1"), ok(1, 200, "1.1.1.1")],
  weekMix: [ok(24 * 8, 100, "9.9.9.9"), bad(24 * 6), ok(24 * 3, 100, "1.1.1.1"), ok(2, 100, "1.1.1.1")],
  evenMedian: [ok(3, 301, "1.1.1.1"), ok(2, 400, "1.1.1.1"), ok(1, 503, "1.1.1.1"), ok(0, 600, "1.1.1.1")],
  noMs: [{ t: NOW - H, ok: true, ip: "1.1.1.1", source: "test" }],
};
const score = Object.entries(histories).map(([name, results]) => {
  const s = core.scoreOf(results, NOW);
  return {
    name,
    results,
    now: NOW,
    expect: { value: s.value, medianMs: s.medianMs, samples: s.samples, okCount: s.okCount, lastIp: s.lastIp, lastOk: s.lastOk, lastMs: s.lastMs, stale: s.stale, ipSince: s.ipSince, weekOk: s.week.ok, weekTotal: s.week.total, band: core.scoreBand(s.value), reliability: s.reliability },
  };
});

// ---------- username ----------
const tryRender = (template, vars) => {
  try {
    return { ok: core.renderUsername(template, vars) };
  } catch (e) {
    return { error: e.message };
  }
};
const usernameCases = [
  ["user-session-{session}", { session: 7 }],
  ["user-{country}-{city}-{session}", { session: 1, country: "ES", city: "madrid" }],
  ["plain", {}],
  ["user-{session}", {}],
  ["user-{country}", { country: "  " }],
  ["user-{zone}", { session: 1 }],
  ["{session}{session}", { session: 12 }],
];
const username = usernameCases.map(([template, vars]) => ({ template, session: vars.session ?? null, country: vars.country ?? "", city: vars.city ?? "", tokens: core.templateTokens(template), usesSession: core.usesSession(template), expect: tryRender(template, vars) }));
const nextSession = [[null, 1, 5], [1, 1, 5], [4, 1, 5], [5, 1, 5], [9, 1, 5], [0, 1, 5], [3, 3, 3]].map(([current, start, end]) => ({ current, start, end, expect: core.nextSession(current, start, end) }));

// ---------- routing ----------
// "all" mode: Chrome's bypass list (direct + bypass hosts and their subdomains) -> DIRECT.
// "only" mode: the extension's PAC script.
const runPac = (pac, host) => {
  const ctx = { dnsDomainIs: (h, d) => h.endsWith(d) };
  vm.runInNewContext(pac, ctx);
  return ctx.FindProxyForURL(`https://${host}/`, host) !== "DIRECT";
};
const hosts = ["example.com", "www.example.com", "shop.example.com", "a.shop.example.com", "badshop.example.com", "api.test", "x.api.test", "myapi.test", "bank.example", "login.bank.example", "hub.test", "api.ipify.org", "icanhazip.com", "checkip.amazonaws.com", "news.site", "SHOP.Example.COM"];
const configs = [
  { name: "all", only: [], bypass: [], direct: ["hub.test"] },
  { name: "allWithBypass", only: [], bypass: ["bank.example", "*.cdn.test"], direct: ["hub.test"] },
  { name: "only", only: ["shop.example.com", "*.api.test"], bypass: [], direct: ["hub.test"] },
  { name: "onlyWithBypass", only: ["shop.example.com", "api.test", "bank.example"], bypass: ["bank.example"], direct: ["hub.test"] },
];
const routing = configs.map((c) => ({
  ...c,
  expect: Object.fromEntries(
    hosts.map((h) => {
      const skip = [...c.direct, ...c.bypass];
      const proxied = c.only.length ? runPac(core.buildOnlyPac("PROXY p:1", c.only, skip), h) : !core.hostIn(h, skip);
      return [h, proxied];
    }),
  ),
}));

// ---------- IP parsing, names, reputation ----------
const ipTexts = ['{"ip":"1.2.3.4"}', "1.2.3.4\n", "  203.0.113.9  ", "999.1.1.1", "not an ip 1.2.3.4", '{"ip": "2001:db8::1"}', "2001:db8::1", "{bad json", '{"origin":"1.2.3.4"}', "", "1.2.3", "fe80::1%lo0"];
const parseIp = ipTexts.map((text) => ({ text, expect: core.parseIp(text) }));
const nameCases = [
  { name: "Madrid", usernameTemplate: "u1", host: "p.example", port: 80 },
  { name: "", usernameTemplate: "u1", host: "p.example", port: 80 },
  { name: "p.example:80", usernameTemplate: "user-{session}", host: "p.example", port: 80 },
  { name: "P.EXAMPLE", usernameTemplate: "", host: "p.example", port: 80 },
  { name: "", usernameTemplate: "  ", host: "p.example", port: 8080 },
];
const displayName = nameCases.map((p) => ({ ...p, expect: core.displayName(p) }));
const reps = [
  { risk: 0, flags: [], type: "Residential", provider: "ISP" },
  { risk: 40, flags: [], type: "Business", provider: null },
  { risk: 10, flags: ["vpn"], type: null, provider: null },
  { risk: 80, flags: [], type: null, provider: null },
  { risk: null, flags: ["proxy", "anonymous"], type: "Wireless", provider: null },
  { risk: 5, flags: ["hosting"], type: "Hosting", provider: null },
  { risk: null, flags: [], type: null, provider: null },
];
const reputation = reps.map((r) => {
  const l = core.reputationLabel({ ...r, checkedAt: 0 });
  return { ...r, expect: { text: l.text, tone: l.tone } };
});

const json = JSON.stringify({ note: "Generated by ci/fixtures.mjs from the ProxyDeck extension. Do not edit.", score, username, nextSession, routing, parseIp, displayName, reputation }, null, 1) + "\n";
const file = join(here, "..", "Tests", "Fixtures", "parity.json");
if (process.argv.includes("--check")) {
  let old = "";
  try { old = readFileSync(file, "utf8"); } catch {}
  if (old !== json) {
    console.error("Tests/Fixtures/parity.json is out of date: run `node proxydeck-ios/ci/fixtures.mjs` and commit it.");
    process.exit(1);
  }
  console.log("parity.json is up to date");
} else {
  writeFileSync(file, json);
  console.log(`wrote ${file}`);
}
