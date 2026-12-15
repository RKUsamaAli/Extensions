import { describe, expect, it } from "vitest";
import {
  authFailAction,
  BROWSER_ONLY_RETRY_MS,
  browserOnlyText,
  recheckVerdict,
  refusedText,
} from "../src/core/recheck";

describe("recheckVerdict", () => {
  it("server ok means only the browser was refused", () => {
    expect(recheckVerdict({ ok: true, ip: "1.2.3.4", ms: 120, username: "u-1" })).toBe("browser");
  });
  it("server failure means a real failure", () => {
    expect(recheckVerdict({ ok: false, error: "Proxy login failed (407)", username: "u-1" })).toBe("proxy");
  });
  it("no answer is unknown", () => {
    expect(recheckVerdict(null)).toBe("unknown");
    expect(recheckVerdict(undefined)).toBe("unknown");
    expect(recheckVerdict({} as never)).toBe("unknown");
  });
});

describe("texts", () => {
  it("says the server got the same 407", () => {
    expect(refusedText({ ok: false, error: "Proxy login failed (407)", username: "u" })).toBe(
      "The proxy refused the login (407) · the server got the same answer",
    );
  });
  it("names another server error", () => {
    expect(refusedText({ ok: false, error: "Timed out", username: "u" })).toContain("failed too: Timed out");
  });
  it("logs the username and the server result", () => {
    const t = browserOnlyText({ ok: true, ip: "1.2.3.4", ms: 99, username: "user-5" });
    expect(t).toContain("user-5");
    expect(t).toContain("1.2.3.4, 99 ms");
  });
});

describe("authFailAction", () => {
  const now = 1_000_000_000;
  it("retries the first time the server gets in", () => {
    expect(authFailAction("browser", null, now)).toBe("retry");
    expect(authFailAction("browser", now - BROWSER_ONLY_RETRY_MS - 1, now)).toBe("retry");
  });
  it("gives up as a browser problem after a recent retry", () => {
    expect(authFailAction("browser", now - 60_000, now)).toBe("off_browser");
  });
  it("turns off as a wrong login when the server fails or can't be asked", () => {
    expect(authFailAction("proxy", null, now)).toBe("off_login");
    expect(authFailAction("unknown", null, now)).toBe("off_login");
  });
});
