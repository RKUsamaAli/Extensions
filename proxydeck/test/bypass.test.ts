import { describe, expect, it } from "vitest";
import { BROWSER_BYPASS, bypassRules, hostIn } from "../src/core/bypass";
import { isDirectUrl } from "../src/core/health";
import { buildTestPac } from "../src/core/pac";

describe("sites that skip the proxy", () => {
  it("expands a site to itself and its subdomains for Chrome's bypass list", () => {
    expect(bypassRules(["example.com", "*.cdn.test", "10.0.0.5", " "])).toEqual(["example.com", "*.example.com", "cdn.test", "*.cdn.test", "10.0.0.5"]);
  });
  it("matches a site and its subdomains, not look-alikes", () => {
    expect(hostIn("example.com", ["example.com"])).toBe(true);
    expect(hostIn("a.b.example.com", ["example.com"])).toBe(true);
    expect(hostIn("badexample.com", ["example.com"])).toBe(false);
    expect(isDirectUrl("https://www.example.com/x", ["example.com"])).toBe(true);
    expect(isDirectUrl("https://other.com/", ["example.com"])).toBe(false);
  });
  it("skips the browser's own background services", () => {
    expect(BROWSER_BYPASS).toContain("update.googleapis.com");
    expect(BROWSER_BYPASS.some((h) => h === "google.com" || h === "www.google.com" || h === "accounts.google.com")).toBe(false);
  });
  it("the test PAC sends skipped sites DIRECT, subdomains too", () => {
    const pac = buildTestPac([], "PROXY p:80", ["example.com"]);
    const FindProxyForURL = new Function(
      "isPlainHostName", "shExpMatch", "isInNet", "dnsDomainIs",
      `${pac}; return FindProxyForURL;`,
    )(() => false, () => false, () => false, (h: string, d: string) => h.endsWith(d)) as (u: string, h: string) => string;
    expect(FindProxyForURL("https://www.example.com/", "www.example.com")).toBe("DIRECT");
    expect(FindProxyForURL("https://example.com/", "example.com")).toBe("DIRECT");
    expect(FindProxyForURL("https://other.com/", "other.com")).toBe("PROXY p:80");
  });
});
