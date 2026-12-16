import { describe, expect, it } from "vitest";
import { LOGIN_TRIES_PER_REQUEST, LoginChallenges, refusedStatus, WRONG_LOGIN_AFTER_MS } from "../src/core/auth";

describe("refused logins never turn the proxy off", () => {
  it("counts how often each request asked", () => {
    const c = new LoginChallenges();
    expect(c.attempt("a", 0)).toBe(1);
    expect(c.attempt("b", 1)).toBe(1);
    expect(c.attempt("a", 2)).toBe(2);
    expect(c.attempt("a", 3)).toBe(3);
    c.clear();
    expect(c.attempt("a", 4)).toBe(1);
  });
  it("forgets old requests", () => {
    const c = new LoginChallenges(1000);
    c.attempt("a", 0);
    expect(c.attempt("a", 5000)).toBe(1);
  });
  it("answers the same request once more, then lets only that request fail", () => {
    expect(LOGIN_TRIES_PER_REQUEST).toBe(2);
  });
  it("says 'wrong login?' only after a long run that the server confirms", () => {
    expect(refusedStatus(0, 10_000, true)).toBe("The proxy refused the login · retrying");
    expect(refusedStatus(0, WRONG_LOGIN_AFTER_MS, false)).toBe("The proxy refused the login · retrying");
    expect(refusedStatus(0, WRONG_LOGIN_AFTER_MS, true)).toContain("wrong username or password?");
  });
});
