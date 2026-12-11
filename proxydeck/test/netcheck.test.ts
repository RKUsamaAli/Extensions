import { describe, expect, it } from "vitest";
import { checkErrorText, deviceOnline, isConnectionError } from "../src/core/netcheck";

describe("no internet vs. a broken proxy", () => {
  it("knows connection errors", () => {
    expect(isConnectionError("Failed to fetch")).toBe(true);
    expect(isConnectionError("TypeError: NetworkError when attempting to fetch resource.")).toBe(true);
    expect(isConnectionError("IP check HTTP 502")).toBe(false);
    expect(isConnectionError("The proxy refused the login (407)")).toBe(false);
    expect(checkErrorText("Failed to fetch")).toBe("Couldn't connect through the proxy");
    expect(checkErrorText("IP check HTTP 502")).toBe("IP check HTTP 502");
  });

  it("is offline when the browser says so, or the server (always direct) doesn't answer", async () => {
    const up = (async () => new Response("ok")) as unknown as typeof fetch;
    const down = (async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch;
    const seen: string[] = [];
    const spy = (async (u: string) => { seen.push(u); return new Response("ok"); }) as unknown as typeof fetch;
    expect(await deviceOnline("https://hub.example/", { fetchFn: spy })).toBe(true);
    expect(seen).toEqual(["https://hub.example/healthz"]);
    expect(await deviceOnline("https://hub.example", { fetchFn: up, onLine: false })).toBe(false);
    expect(await deviceOnline("https://hub.example", { fetchFn: down })).toBe(false);
    // a server error still proves the device is online
    expect(await deviceOnline("https://hub.example", { fetchFn: (async () => new Response("x", { status: 500 })) as unknown as typeof fetch })).toBe(true);
  });
});
