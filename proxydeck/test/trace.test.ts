import { describe, expect, it } from "vitest";
import { ChallengeCounter, describeChallenge, originOf, passwordTag, shortUrl, TraceLimiter } from "../src/core/trace";

const challenge = {
  requestId: "42",
  method: "GET",
  url: "https://api.ipify.org/?format=json&token=secret",
  type: "xmlhttprequest",
  initiator: "chrome-extension://abc",
  tabId: -1,
  isProxy: true,
  scheme: "basic",
  realm: "Proxy",
  challenger: { host: "203.0.113.5", port: 50100 },
};

describe("passwordTag", () => {
  it("matches the servers' tag (lib/proxyCheck.js passwordTag)", () => {
    expect(passwordTag("pw")).toBe("3206");
    expect(passwordTag("")).toBe("1cd9");
    expect(passwordTag("pässwörd-123")).toBe("4992");
  });
});

describe("request text", () => {
  it("drops the query and says who started it", () => {
    expect(shortUrl("https://api.ipify.org/?format=json&token=secret")).toBe("api.ipify.org/");
    expect(shortUrl("http://example.com/a")).toBe("http://example.com/a");
    expect(originOf("chrome-extension://abc", -1)).toBe("extension");
    expect(originOf("https://shop.example.com", 3)).toBe("site shop.example.com");
    expect(originOf(undefined, 7)).toBe("tab 7");
    expect(originOf(undefined, -1)).toBe("browser");
  });
});

describe("describeChallenge", () => {
  it("shows the username and only a tag of the password", () => {
    const t = describeChallenge(challenge, 2, { authCredentials: { username: "user-ES-5", password: "pw" } });
    expect(t).toContain("login asked #2 by proxy 203.0.113.5:50100 (basic realm \"Proxy\")");
    expect(t).toContain("req 42 · GET api.ipify.org/ · xmlhttprequest · from extension");
    expect(t).toContain("sent user user-ES-5, password 2 chars #3206");
    expect(t).not.toContain("secret");
  });
  it("says when nothing was sent", () => {
    expect(describeChallenge(challenge, 1, { cancel: true })).toContain("cancelled (no login sent)");
    expect(describeChallenge(challenge, 1, {})).toContain("not answered");
  });
});

describe("limits", () => {
  it("lets through at most max lines per window and reports what it skipped", () => {
    const l = new TraceLimiter(2, 1000);
    expect(l.take(0)).toBe(0);
    expect(l.take(1)).toBe(0);
    expect(l.take(2)).toBeNull();
    expect(l.take(3)).toBeNull();
    expect(l.take(1001)).toBe(2);
  });
  it("counts challenges per request", () => {
    const c = new ChallengeCounter(1000);
    expect(c.add("a", 0)).toBe(1);
    expect(c.add("a", 10)).toBe(2);
    expect(c.count("a")).toBe(2);
    expect(c.count("b")).toBe(0);
    c.add("b", 2000);
    expect(c.count("a")).toBe(0);
  });
});
