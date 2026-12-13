// Test doubles for the iOS tests (CI and local): a web site and proxies that need a login.
//
//   origin      127.0.0.1:18080  answers IP checks and /echo; tells which way a request came
//   HTTP proxy  127.0.0.1:18081  CONNECT + absolute-form GET, Proxy-Authorization required
//   SOCKS5      127.0.0.1:18082  username/password required
//   SOCKS4a     127.0.0.1:18083  any user id except "bad"
//
// Login: username "user" or "user-session-<n>", password "secret". The exit IP is
// 203.0.113.<n> (10 without a session), so "New IP" can be checked. Direct requests show
// 198.51.100.1. Every destination is served by the origin, except "blackhole.test" (refused).
//
//   node ci/fakes.mjs            start all (Ctrl-C to stop)
//   import { startFakes } ...    from tests
import http from "node:http";
import net from "node:net";

export const PORTS = { origin: 18080, http: 18081, socks5: 18082, socks4: 18083 };
export const PASSWORD = "secret";
export const DIRECT_IP = "198.51.100.1";

/** null when the login is wrong, else the exit IP for it. */
export function exitIp(user, pass, needPass = true) {
  if (needPass && pass !== PASSWORD) return null;
  const m = /^user(?:-session-(\d{1,3}))?$/.exec(String(user ?? ""));
  if (!m) return null;
  return `203.0.113.${m[1] ? Number(m[1]) % 256 : 10}`;
}

function origin() {
  return http.createServer((req, res) => {
    const via = req.headers["x-fake-via"] || "direct";
    const ip = req.headers["x-fake-exit"] || DIRECT_IP;
    const u = new URL(req.url, "http://x");
    let body;
    if (u.pathname === "/echo") {
      body = JSON.stringify({ via, ip, host: req.headers.host ?? "", method: req.method, path: req.url, headers: req.headers });
      res.setHeader("Content-Type", "application/json");
    } else if (u.searchParams.get("format") === "json") {
      body = JSON.stringify({ ip });
      res.setHeader("Content-Type", "application/json");
    } else {
      body = `${ip}\n`;
      res.setHeader("Content-Type", "text/plain");
    }
    res.setHeader("X-Fake-Via", via);
    res.end(body);
  });
}

/** Sends the tunnelled HTTP request on to the origin with the exit IP added to its headers. */
function pipeToOrigin(client, ip, via, first = Buffer.alloc(0)) {
  let head = first;
  const onData = (d) => {
    head = Buffer.concat([head, d]);
    const end = head.indexOf("\r\n\r\n");
    if (end < 0) return;
    client.off("data", onData);
    client.pause();
    const lineEnd = head.indexOf("\r\n");
    const extra = `\r\nX-Fake-Exit: ${ip}\r\nX-Fake-Via: ${via}`;
    const out = Buffer.concat([head.subarray(0, lineEnd), Buffer.from(extra), head.subarray(lineEnd)]);
    const up = net.connect(PORTS.origin, "127.0.0.1", () => {
      up.write(out);
      client.pipe(up);
      up.pipe(client);
      client.resume();
    });
    up.on("error", () => client.destroy());
    client.on("error", () => up.destroy());
  };
  client.on("data", onData);
  if (first.length) onData(Buffer.alloc(0));
}

function basicLogin(header) {
  const m = /^Basic\s+(.+)$/i.exec(header ?? "");
  if (!m) return [null, null];
  const s = Buffer.from(m[1], "base64").toString();
  const i = s.indexOf(":");
  return i < 0 ? [s, ""] : [s.slice(0, i), s.slice(i + 1)];
}

function httpProxy() {
  const server = http.createServer((req, res) => {
    // Absolute-form request: http://host/path
    const ip = exitIp(...basicLogin(req.headers["proxy-authorization"]));
    if (!ip) {
      res.writeHead(407, { "Proxy-Authenticate": 'Basic realm="fake"', Connection: "close" });
      return res.end("login required\n");
    }
    let target;
    try { target = new URL(req.url); } catch { res.writeHead(400); return res.end(); }
    if (target.hostname === "blackhole.test") { res.writeHead(502); return res.end("refused\n"); }
    const headers = { ...req.headers, "x-fake-exit": ip, "x-fake-via": "http" };
    delete headers["proxy-authorization"];
    const up = http.request({ host: "127.0.0.1", port: PORTS.origin, method: req.method, path: target.pathname + target.search, headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on("error", () => { res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  server.on("connect", (req, client, first) => {
    const ip = exitIp(...basicLogin(req.headers["proxy-authorization"]));
    if (!ip) return client.end("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"fake\"\r\nContent-Length: 0\r\n\r\n");
    if (String(req.url).startsWith("blackhole.test")) return client.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n");
    client.write("HTTP/1.1 200 Connection established\r\n\r\n");
    pipeToOrigin(client, ip, "http-connect", first);
  });
  return server;
}

/** Reads exactly n bytes from a socket (with what is already buffered). */
function reader(sock) {
  let buf = Buffer.alloc(0);
  let wait = null;
  sock.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    if (wait && buf.length >= wait.n) { const w = wait; wait = null; w.resolve(take(w.n)); }
  });
  sock.on("close", () => wait?.reject(new Error("closed")));
  const take = (n) => { const out = buf.subarray(0, n); buf = buf.subarray(n); return out; };
  return {
    read: (n) => new Promise((resolve, reject) => { if (buf.length >= n) resolve(take(n)); else wait = { n, resolve, reject }; }),
    until0: async () => { const out = []; for (;;) { const b = (await new Promise((resolve, reject) => { if (buf.length >= 1) resolve(take(1)); else wait = { n: 1, resolve, reject }; }))[0]; if (b === 0) return Buffer.from(out).toString(); out.push(b); } },
    rest: () => take(buf.length),
    detach: () => sock.removeAllListeners("data"),
  };
}

function socks5() {
  return net.createServer(async (sock) => {
    sock.on("error", () => {});
    const r = reader(sock);
    try {
      const [ver, n] = await r.read(2);
      const methods = [...(await r.read(n))];
      if (ver !== 5 || !methods.includes(2)) return sock.end(Buffer.from([5, 0xff]));
      sock.write(Buffer.from([5, 2]));
      const [, ul] = await r.read(2);
      const user = (await r.read(ul)).toString();
      const [pl] = await r.read(1);
      const pass = (await r.read(pl)).toString();
      const ip = exitIp(user, pass);
      if (!ip) return sock.end(Buffer.from([1, 1]));
      sock.write(Buffer.from([1, 0]));
      const [, cmd, , atyp] = await r.read(4);
      let host;
      if (atyp === 3) { const [l] = await r.read(1); host = (await r.read(l)).toString(); }
      else if (atyp === 1) host = [...(await r.read(4))].join(".");
      else { await r.read(16); host = "ipv6"; }
      await r.read(2);
      if (cmd !== 1 || host === "blackhole.test") return sock.end(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0]));
      sock.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
      const first = r.rest();
      r.detach();
      pipeToOrigin(sock, ip, "socks5", first);
    } catch { sock.destroy(); }
  });
}

function socks4() {
  return net.createServer(async (sock) => {
    sock.on("error", () => {});
    const r = reader(sock);
    try {
      const [ver, cmd] = await r.read(2);
      await r.read(2);
      const addr = [...(await r.read(4))];
      const user = await r.until0();
      const host = addr[0] === 0 && addr[1] === 0 && addr[2] === 0 && addr[3] !== 0 ? await r.until0() : addr.join(".");
      const ip = exitIp(user, null, false);
      if (ver !== 4 || cmd !== 1) return sock.end(Buffer.from([0, 0x5b, 0, 0, 0, 0, 0, 0]));
      if (!ip) return sock.end(Buffer.from([0, 0x5d, 0, 0, 0, 0, 0, 0]));
      if (host === "blackhole.test") return sock.end(Buffer.from([0, 0x5b, 0, 0, 0, 0, 0, 0]));
      sock.write(Buffer.from([0, 0x5a, 0, 0, 0, 0, 0, 0]));
      const first = r.rest();
      r.detach();
      pipeToOrigin(sock, ip, "socks4", first);
    } catch { sock.destroy(); }
  });
}

export async function startFakes(host = "127.0.0.1") {
  const servers = [[origin(), PORTS.origin], [httpProxy(), PORTS.http], [socks5(), PORTS.socks5], [socks4(), PORTS.socks4]];
  await Promise.all(servers.map(([s, p]) => new Promise((res, rej) => { s.once("error", rej); s.listen(p, host, res); })));
  return { close: () => Promise.all(servers.map(([s]) => new Promise((res) => { s.closeAllConnections?.(); s.close(() => res()); }))) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await startFakes();
  console.log(`fakes up: origin ${PORTS.origin}, http ${PORTS.http}, socks5 ${PORTS.socks5}, socks4 ${PORTS.socks4}`);
}
