import { describe, expect, it } from "vitest";
import { firstOk } from "../src/core/race";

const after = (ms: number, v: string) => (signal: AbortSignal) =>
  new Promise<string>((resolve, reject) => {
    const t = setTimeout(() => resolve(v), ms);
    signal.addEventListener("abort", () => { clearTimeout(t); reject(new Error("aborted")); });
  });
const failAfter = (ms: number, err: Error) => () =>
  new Promise<string>((_, reject) => setTimeout(() => reject(err), ms));

describe("firstOk (IP check race)", () => {
  it("takes the first answer and stops the others", async () => {
    let aborted = 0;
    const slow = (signal: AbortSignal) => new Promise<string>((_, reject) => signal.addEventListener("abort", () => { aborted++; reject(new Error("aborted")); }));
    expect(await firstOk([slow, after(5, "b"), slow])).toBe("b");
    expect(aborted).toBe(2);
  });
  it("a failing service doesn't hold up a working one", async () => {
    expect(await firstOk([failAfter(1, new Error("blocked")), after(10, "ok")])).toBe("ok");
  });
  it("rejects with the last error when all fail", async () => {
    await expect(firstOk([failAfter(1, new Error("a")), failAfter(3, new Error("b"))])).rejects.toThrow("b");
  });
  it("a final error (407) stops at once", async () => {
    const e407 = new Error("407");
    const t = Date.now();
    await expect(firstOk([failAfter(1, e407), after(200, "late")], (e) => e === e407)).rejects.toBe(e407);
    expect(Date.now() - t).toBeLessThan(150);
  });
});
