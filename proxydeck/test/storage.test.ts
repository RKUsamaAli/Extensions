import { beforeEach, describe, expect, it, vi } from "vitest";

const rt = () => (globalThis as unknown as { chrome: { runtime: { lastError?: { message: string } } } }).chrome.runtime;

// A fake storage area that counts reads, answers a moment later (like the browser)
// and can be told to fail the next write.
function area() {
  const data: Record<string, unknown> = {};
  const a = {
    data,
    reads: 0,
    failNext: false,
    get(keys: Record<string, unknown> | string[] | null, cb: (v: Record<string, unknown>) => void) {
      a.reads++;
      const out: Record<string, unknown> = {};
      if (Array.isArray(keys)) for (const k of keys) { if (k in data) out[k] = structuredClone(data[k]); }
      else if (keys) for (const [k, d] of Object.entries(keys)) out[k] = k in data ? structuredClone(data[k]) : d;
      setTimeout(() => cb(out), 1);
    },
    set(patch: Record<string, unknown>, cb: () => void) {
      if (a.failNext) {
        a.failNext = false;
        rt().lastError = { message: "quota" };
        setTimeout(() => {
          cb();
          rt().lastError = undefined;
        }, 1);
        return;
      }
      Object.assign(data, structuredClone(patch));
      setTimeout(cb, 1);
    },
    remove(_k: string[], cb: () => void) {
      setTimeout(cb, 1);
    },
  };
  return a;
}

let local: ReturnType<typeof area>;
let session: ReturnType<typeof area>;

async function fresh() {
  vi.resetModules();
  local = area();
  session = area();
  (globalThis as unknown as { chrome: unknown }).chrome = { runtime: {}, storage: { local, session, onChanged: { addListener() {} } } } as never;
  return import("../src/shared/storage");
}

const proxy = (id: string) => ({ id, name: id, scheme: "http" as const, host: `${id}.example.com`, port: 80, usernameTemplate: "u", password: "p", country: "", city: "", sessionStart: 0, sessionEnd: 0 });

describe("settings kept in memory by the worker", () => {
  beforeEach(() => vi.useRealTimers());

  it("reads storage once, then answers from memory", async () => {
    const st = await fresh();
    await st.getLocal();
    await st.getSession();
    const before = local.reads + session.reads;
    for (let i = 0; i < 20; i++) {
      await st.getLocal();
      await st.getSession();
      await st.getSessionKeys(["profiles", "sessionId"]);
    }
    expect(local.reads + session.reads).toBe(before);
  });

  it("a write shows at once, and is saved", async () => {
    const st = await fresh();
    await st.getLocal();
    const w = st.setLocal({ enabled: true });
    expect((await st.getLocal()).enabled).toBe(true);
    await w;
    expect(local.data.enabled).toBe(true);
  });

  it("a read that started before a write never brings back the old value", async () => {
    const st = await fresh();
    local.data.enabled = false;
    const early = st.getLocal(); // still reading storage...
    await st.setLocal({ enabled: true }); // ...while this is written
    await early;
    expect((await st.getLocal()).enabled).toBe(true);
  });

  it("a failed write is not kept in memory", async () => {
    const st = await fresh();
    await st.getSession();
    session.failNext = true;
    await expect(st.setSession({ exitIp: "203.0.113.7" })).rejects.toThrow(/quota/);
    expect((await st.getSession()).exitIp).toBe(null);
  });

  it("big entries (logs, check history) are always read from storage, never kept", async () => {
    const st = await fresh();
    await st.getSession();
    await st.setSession({ logs: [{ id: "1", t: 1, level: "info", event: "x" }] });
    const reads = session.reads;
    expect((await st.getSessionKeys(["logs"])).logs).toHaveLength(1);
    expect(session.reads).toBe(reads + 1);
    expect("logs" in (await st.getSession())).toBe(false);
  });

  it("the login answer is ready without waiting once storage was read", async () => {
    vi.resetModules();
    local = area();
    session = area();
    session.data.profiles = [proxy("a"), proxy("b")];
    local.data.enabled = true;
    local.data.activeProfileId = "b";
    (globalThis as unknown as { chrome: unknown }).chrome = { runtime: {}, storage: { local, session, onChanged: { addListener() {} } } } as never;
    const st = await import("../src/shared/storage");
    expect(st.loginStateNow()).toBe(null); // read when the worker starts, a moment later
    await st.loginState();
    expect(st.loginStateNow()?.profile?.id).toBe("b");
    // A switch is seen by the very next login, before the write finished.
    const w = st.setLocal({ activeProfileId: "a" });
    expect(st.loginStateNow()?.profile?.id).toBe("a");
    await w;
    void st.setLocal({ enabled: false });
    expect(st.loginStateNow()?.enabled).toBe(false);
  });

  it("scores come from the server list and are cleared with the server data", async () => {
    const st = await fresh();
    await st.setSession({ scores: { a: { v: 90 } } });
    expect((await st.getSessionKeys(["scores"])).scores).toEqual({ a: { v: 90 } });
    await st.clearServerData();
    expect((await st.getSessionKeys(["scores", "listVersion"]))).toEqual({ scores: {}, listVersion: null });
  });
});
