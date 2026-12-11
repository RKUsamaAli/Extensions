import { afterEach, describe, expect, it, vi } from "vitest";
import { send } from "../src/shared/messages";

const ok = { ok: true } as const;
function fakeRuntime(answers: Array<"hang" | "notReady" | "ok">) {
  const calls: string[] = [];
  (globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {
      sendMessage: (msg: { type: string }) => {
        calls.push(msg.type);
        const a = answers.shift() ?? "ok";
        if (a === "hang") return new Promise(() => {});
        if (a === "notReady") return Promise.reject(new Error("Could not establish connection. Receiving end does not exist."));
        return Promise.resolve(ok);
      },
    },
  };
  return calls;
}

describe("send while the background is asleep", () => {
  afterEach(() => vi.useRealTimers());

  it("asks again when getAuth gets no answer, instead of failing at once", async () => {
    vi.useFakeTimers();
    const calls = fakeRuntime(["hang", "ok"]);
    const p = send({ type: "getAuth" });
    await vi.advanceTimersByTimeAsync(8_000);
    await expect(p).resolves.toEqual(ok);
    expect(calls).toEqual(["getAuth", "getAuth"]);
  });

  it("retries a read-only message when the background isn't ready yet", async () => {
    vi.useFakeTimers();
    const calls = fakeRuntime(["notReady", "ok"]);
    const p = send({ type: "listProfiles" });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(p).resolves.toEqual(ok);
    expect(calls.length).toBe(2);
  });

  it("never sends a change twice", async () => {
    vi.useFakeTimers();
    const calls = fakeRuntime(["notReady", "ok"]);
    const r = await send({ type: "setEnabled", enabled: true } as never);
    expect(r.ok).toBe(false);
    expect(calls.length).toBe(1);
  });

  it("gives up with a clear message after three tries", async () => {
    vi.useFakeTimers();
    fakeRuntime(["hang", "hang", "hang"]);
    const p = send({ type: "getAuth" });
    await vi.advanceTimersByTimeAsync(40_000);
    const r = await p;
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toMatch(/didn't answer/);
  });
});
