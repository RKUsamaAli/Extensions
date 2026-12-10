'use strict';
// Webshare usage statistics: keys are stored encrypted and never returned; users see only their own usage.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeServices, addUser, adminOf, startApp, extClient } = require('./helpers');

const ORG_KEY = 'orgkey-aaaaaaaaaaaaaaaa1111';
const USER_KEY = 'userkey-bbbbbbbbbbbbbbbb2222';

/** Fake Webshare API. Records calls; answers per key / X-Subuser. */
function fakeWebshare() {
    const calls = [];
    const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
    const fetchImpl = async (url, { headers }) => {
        const u = new URL(url);
        const key = String(headers.Authorization || '').replace(/^Token /, '');
        const sub = headers['X-Subuser'] || null;
        calls.push({ path: u.pathname, key, sub, query: Object.fromEntries(u.searchParams) });
        if (key !== ORG_KEY && key !== USER_KEY) return json({ detail: 'Invalid token.' }, 401);
        const who = sub ? `sub${sub}` : key === ORG_KEY ? 'org' : 'user';
        switch (u.pathname) {
            case '/api/v2/profile/':
                return json({ email: key === ORG_KEY ? 'boss@example.com' : 'me@example.com' });
            case '/api/v2/subscription/':
                // clock starts 2026-01-01; the cycle began 2025-12-20
                return json({ id: 1, term: 'monthly', start_date: '2025-12-20T10:00:00Z', end_date: '2026-01-19T10:00:00Z' });
            case '/api/v2/subscription/plan/':
                return json({ count: 1, next: null, results: [{ status: 'active', bandwidth_limit: 250 }] });
            case '/api/v2/subuser/':
                return json({ count: 2, next: null, results: [
                    { id: 11, label: 'Sara', proxy_limit: 5, max_thread_count: 50, aggregate_stats: { bandwidth_total: 1000 }, bandwidth_use_start_date: '2025-12-28T00:00:00Z', bandwidth_use_end_date: '2026-01-27T00:00:00Z' },
                    { id: 12, label: 'Omar', proxy_limit: 0, max_thread_count: 50, aggregate_stats: null }
                ] });
            case '/api/v2/stats/aggregate/': {
                const bw = { org: 9e9, user: 2e9, sub11: 1e9 }[who];
                const future = Date.parse(u.searchParams.get('timestamp__lte')) > Date.UTC(2026, 0, 1);
                return json({ bandwidth_total: bw, bandwidth_projected: future ? bw * 3 : bw, requests_total: 1000, requests_successful: 950, requests_failed: 50, last_request_sent_at: '2026-01-01T00:00:00Z',
                    error_reasons: [{ reason: 'client_connect_forbidden_host', how_to_fix: 'Do not use this host', http_status: 403, count: 30 }, { reason: 'timeout', count: 20 }] });
            }
            case '/api/v2/proxy/activity/':
                assert.equal(u.searchParams.get('error_reason'), '*');
                return json({ count: 4, next: null, results: [
                    { timestamp: '2025-12-31T10:00:00Z', hostname: 'bad.example.com', domain: 'example.com', error_reason: 'target_connect_unknown_error', error_reason_how_to_fix: 'Target down', bytes: 0 },
                    { timestamp: '2025-12-31T11:00:00Z', hostname: 'bad.example.com', domain: 'example.com', error_reason: 'target_connect_unknown_error', bytes: 10 },
                    { timestamp: '2025-12-31T12:00:00Z', hostname: 'bad.example.com', domain: 'example.com', error_reason: 'target_read_idle_timeout', bytes: 0 },
                    { timestamp: '2025-12-30T12:00:00Z', hostname: 'blocked.test', domain: 'blocked.test', error_reason: 'client_connect_forbidden_host', bytes: 0 }
                ] });
            case '/api/v2/stats/':
                return json([
                    { timestamp: '2025-12-31T10:00:00Z', is_projected: false, bandwidth_total: 300, requests_total: 3, requests_failed: 1 },
                    { timestamp: '2025-12-31T11:00:00Z', is_projected: false, bandwidth_total: 200, requests_total: 2, requests_failed: 0 },
                    { timestamp: '2025-12-31T23:00:00Z', is_projected: true, bandwidth_total: 9999, requests_total: 99, requests_failed: 0 }
                ]);
        }
        return json({}, 404);
    };
    return { calls, fetchImpl };
}

const codeOf = async (p) => { try { await p; } catch (e) { return e.code; } return null; };

test('admin key: checked with Webshare, stored encrypted, never returned', async () => {
    const ws = fakeWebshare();
    const s = makeServices({ webshareFetch: ws.fetchImpl });
    const admin = adminOf(s);
    const ali = addUser(s, 'ali', { ents: { proxydeck: {} } });

    assert.equal(await codeOf(s.webshare.setOrgKey(admin, 'wrong-key-xxxxxxxxxxxxxx')), 'validation_error');
    assert.equal(await codeOf(s.webshare.setOrgKey(ali, ORG_KEY)), 'forbidden');
    const st = await s.webshare.setOrgKey(admin, ORG_KEY);
    assert.deepEqual({ c: st.connected, l: st.last4, e: st.email }, { c: true, l: '1111', e: 'boss@example.com' });
    const row = s.db.prepare("SELECT * FROM webshare_tokens WHERE owner = 'org'").get();
    assert.ok(!row.token_enc.includes(ORG_KEY), 'encrypted at rest');
    assert.ok(!JSON.stringify(s.webshare.orgStatus(admin)).includes(ORG_KEY));

    const subs = await s.webshare.subusers(admin);
    assert.deepEqual(subs.map((x) => [x.id, x.label, x.limitGb]), [['11', 'Sara', 5], ['12', 'Omar', 0]]);
    assert.equal(await codeOf(s.webshare.subusers(ali)), 'forbidden');

    s.webshare.removeOrgKey(admin);
    assert.equal(s.webshare.orgStatus(admin).connected, false);
});

test('usage: own token, linked sub-user (X-Subuser), whole account for admins; users only see their own', async () => {
    const ws = fakeWebshare();
    const s = makeServices({ webshareFetch: ws.fetchImpl });
    const admin = adminOf(s);
    const sara = addUser(s, 'sara', { ents: { proxydeck: {} } });
    const omar = addUser(s, 'omar', { ents: { proxydeck: {} } });

    // Nothing connected yet.
    assert.equal((await s.webshare.usage(sara, null)).connected, false);

    await s.webshare.setOrgKey(admin, ORG_KEY);
    assert.equal(await codeOf(s.webshare.linkSubuser(admin, sara.id, '99')), 'validation_error', 'unknown sub-user');
    assert.deepEqual(await s.webshare.linkSubuser(admin, sara.id, 11), { id: '11', label: 'Sara' });
    assert.equal(await codeOf(s.webshare.linkSubuser(sara, sara.id, 11)), 'forbidden');

    const u = await s.webshare.usage(sara, null, { days: 7 });
    assert.equal(u.connected, true);
    assert.equal(u.source, 'subuser');
    assert.equal(u.label, 'Sara');
    assert.equal(u.bandwidthBytes, 1e9);
    assert.equal(u.limitBytes, null, 'no limit for a days range');
    assert.equal(u.requests, 1000);
    assert.ok(!('failed' in u) && !('errorReasons' in u) && !('successful' in u), 'users see usage only, no errors');
    const dec31 = u.daily.find((d) => d.day === '2025-12-31');
    assert.deepEqual([dec31.bytes, dec31.requests, dec31.failed], [500, 5, undefined], 'hourly summed by day, projected hours left out');
    const ua = await s.webshare.usage(admin, sara.id, { days: 7 });
    assert.deepEqual([ua.failed, ua.errorReasons[0].reason], [50, 'client_connect_forbidden_host'], 'admins see errors');
    assert.equal(ua.daily.find((d) => d.day === '2025-12-31').failed, 1);
    assert.equal(u.daily.length, 8);
    assert.ok(ws.calls.some((c) => c.path === '/api/v2/stats/aggregate/' && c.sub === '11' && c.key === ORG_KEY), 'X-Subuser sent');

    // Users can't read other users' usage; admins can.
    assert.equal(await codeOf(s.webshare.usage(sara, omar.id)), 'forbidden');
    assert.equal((await s.webshare.usage(admin, sara.id)).source, 'subuser');
    assert.equal((await s.webshare.usage(admin, omar.id)).connected, false);

    // Admin with no link: the whole account's billing cycle (like Webshare's dashboard) and its plan limit.
    const a = await s.webshare.usage(admin, null);
    assert.deepEqual([a.source, a.period, a.bandwidthBytes, a.limitBytes], ['account', 'cycle', 9e9, 250 * 1024 ** 3]);
    assert.equal(a.from, Date.parse('2025-12-20T10:00:00Z'), 'from the subscription start_date');
    assert.equal(a.cycleEnd, Date.parse('2026-01-19T10:00:00Z'));
    assert.equal(a.projectedBytes, 27e9, 'projection to the end of the cycle');
    assert.equal(a.daily[0].day, '2025-12-20');
    assert.ok(ws.calls.some((c) => c.path === '/api/v2/stats/aggregate/' && c.key === ORG_KEY && !c.sub && c.query.timestamp__gte === '2025-12-20T10:00:00.000Z'));
    // A sub-user's cycle is its own limit window.
    const sc = await s.webshare.usage(admin, sara.id);
    assert.equal(sc.from, Date.parse('2025-12-28T00:00:00Z'));
    assert.equal(sc.limitBytes, 5 * 1024 ** 3);
    assert.equal(sc.remainingBytes, 5 * 1024 ** 3 - 1e9);
    // Days ranges have no limit (the limit is per cycle).
    const d7 = await s.webshare.usage(admin, null, { days: 7 });
    assert.deepEqual([d7.period, d7.days, d7.limitBytes, d7.projectedBytes], ['days', 7, null, null]);

    // A user's own token wins over the link.
    const st = await s.webshare.setMyToken(sara, USER_KEY);
    assert.equal(st.last4, '2222');
    const own = await s.webshare.usage(sara, null);
    assert.deepEqual([own.source, own.bandwidthBytes, own.label], ['own', 2e9, 'me@example.com']);
    s.webshare.removeMyToken(sara);
    assert.equal((await s.webshare.usage(sara, null)).source, 'subuser');

    // Results are cached for 10 minutes.
    const n = ws.calls.length;
    await s.webshare.usage(sara, null);
    assert.equal(ws.calls.length, n);

    // Deleting a user removes their key.
    await s.webshare.setMyToken(omar, USER_KEY);
    s.users.remove(omar.id, admin);
    assert.equal(s.db.prepare('SELECT COUNT(*) FROM webshare_tokens WHERE owner = ?').pluck().get(omar.id), 0);
});

test('HTTP: keys never come back; extension sessions are refused', async () => {
    const ws = fakeWebshare();
    const s = makeServices({ webshareFetch: ws.fetchImpl });
    adminOf(s);
    addUser(s, 'sara', { ents: { proxydeck: {} } });
    const { call, close } = await startApp(s);
    try {
        const login = async (username, client = { kind: 'panel' }) =>
            (await call('POST', '/api/v1/auth/login', { body: { username, password: 'password-123', client } })).json.accessToken;
        const A = await login('root-admin');
        const U = await login('sara');
        const X = await login('sara', extClient('proxydeck'));

        const put = await call('PUT', '/api/v1/admin/webshare/key', { token: A, body: { token: ORG_KEY } });
        assert.equal(put.status, 200);
        assert.ok(!put.text.includes(ORG_KEY));
        assert.equal((await call('PUT', '/api/v1/admin/webshare/key', { token: U, body: { token: ORG_KEY } })).status, 403);

        const mine = await call('PUT', '/api/v1/webshare/token', { token: U, body: { token: USER_KEY } });
        assert.equal(mine.status, 200);
        assert.ok(!mine.text.includes(USER_KEY));
        const status = await call('GET', '/api/v1/webshare/status', { token: U });
        assert.equal(status.json.own.last4, '2222');
        assert.ok(!status.text.includes(USER_KEY));

        const usage = await call('GET', '/api/v1/webshare/usage?days=7', { token: U });
        assert.equal(usage.json.source, 'own');
        assert.equal((await call('GET', '/api/v1/webshare/usage', { token: X })).json.code, 'panel_only');
        const bad = await call('PUT', '/api/v1/webshare/token', { token: U, body: { token: 'nope-nope-nope-nope-nope' } });
        assert.equal(bad.status, 400);
    } finally {
        await close();
    }
});

test('failing sites (admins) and the list of sites that skip the proxy', async () => {
    const ws = fakeWebshare();
    const s = makeServices({ webshareFetch: ws.fetchImpl });
    const admin = adminOf(s);
    const ali = addUser(s, 'ali', { ents: { proxydeck: {} } });
    await s.webshare.setOrgKey(admin, ORG_KEY);
    const f = await s.webshare.failingSites(admin, { days: 7 });
    assert.equal(f.sampled, 4);
    assert.deepEqual(f.items.map((x) => [x.host, x.count]), [['bad.example.com', 3], ['blocked.test', 1]]);
    assert.deepEqual(f.items[0].reasons.map((r) => [r.reason, r.count]), [['target_connect_unknown_error', 2], ['target_read_idle_timeout', 1]]);
    assert.equal(await codeOf(s.webshare.failingSites(ali)), 'forbidden');

    const v = s.settings.update({ proxyBypass: ['https://Bad.Example.com/path', '*.cdn.test', 'bad.example.com', ''] }, admin);
    assert.deepEqual(v.proxyBypass, ['bad.example.com', 'cdn.test']);
    assert.throws(() => s.settings.update({ proxyBypass: ['not a host'] }, admin), (e) => e.code === 'validation_error');
    assert.deepEqual(s.settings.getAll().proxyBypass, ['bad.example.com', 'cdn.test']);

    const { call, close } = await startApp(s);
    try {
        const X = (await call('POST', '/api/v1/auth/login', { body: { username: 'ali', password: 'password-123', client: extClient('proxydeck') } })).json.accessToken;
        const b = await call('GET', '/api/v1/bootstrap?ext=proxydeck', { token: X, headers: { 'x-client': 'proxydeck/9.9.9' } });
        assert.deepEqual(b.json.proxyBypass, ['bad.example.com', 'cdn.test'], 'the extension gets the list');
    } finally {
        await close();
    }
});
