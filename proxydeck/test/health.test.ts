import { describe, expect, it } from "vitest";
import { isDirectUrl, parseIp, recentlyOk, IP_CHECK_URLS } from "../src/core/health";

describe("parseIp", () => {
  it("reads JSON and plain answers", () => {
    expect(parseIp('{"ip":"1.2.3.4"}')).toBe("1.2.3.4");
    expect(parseIp("5.6.7.8\n")).toBe("5.6.7.8");
    expect(parseIp("2001:db8::1")).toBe("2001:db8::1");
  });
  it("rejects anything that isn't an IP", () => {
    expect(parseIp("<html>blocked</html>")).toBeNull();
    expect(parseIp('{"ip":42}')).toBeNull();
    expect(parseIp("999.1.1.1")).toBeNull();
    expect(parseIp("")).toBeNull();
  });
  it("has more than one service to fall back on", () => {
    expect(IP_CHECK_URLS.length).toBeGreaterThan(1);
  });
});

describe("isDirectUrl", () => {
  it("treats local, private and server addresses as direct", () => {
    for (const u of ["http://localhost:3000/", "http://127.0.0.1/", "http://10.1.2.3/", "http://172.20.0.1/", "http://192.168.1.1/", "http://router/", "http://[::1]/", "chrome://newtab/"]) {
      expect(isDirectUrl(u), u).toBe(true);
    }
    expect(isDirectUrl("https://hub.example.com/app", ["hub.example.com"])).toBe(true);
  });
  it("treats public sites as going through the proxy", () => {
    for (const u of ["https://example.com/", "http://172.32.0.1/", "https://8.8.8.8/", "https://news.site.co.uk/a"]) {
      expect(isDirectUrl(u), u).toBe(false);
    }
  });
});

describe("recentlyOk", () => {
  it("is true only within the window", () => {
    expect(recentlyOk(1_000, 5_000, 10_000)).toBe(true);
    expect(recentlyOk(1_000, 20_000, 10_000)).toBe(false);
    expect(recentlyOk(null, 5_000)).toBe(false);
  });
});

import { LoginChallenges, within } from "../src/core/auth";
describe("LoginChallenges", () => {
  it("counts only a repeated challenge for the same request as refused", () => {
    const c = new LoginChallenges();
    expect(c.refused("r1", 0)).toBe(false);
    expect(c.refused("r2", 1)).toBe(false); // many requests at once: fine
    expect(c.refused("r3", 2)).toBe(false);
    expect(c.refused("r1", 3)).toBe(true); // same request asked again: login refused
  });
  it("forgets old requests", () => {
    const c = new LoginChallenges(1000);
    c.refused("r1", 0);
    expect(c.refused("r1", 5000)).toBe(false);
  });
  it("within() falls back after the timeout", async () => {
    expect(await within(new Promise((r) => setTimeout(() => r("late"), 50)), 5, "fallback")).toBe("fallback");
    expect(await within(Promise.resolve("ok"), 50, "fallback")).toBe("ok");
  });
});
