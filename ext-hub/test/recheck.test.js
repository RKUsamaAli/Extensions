'use strict';
// After a browser 407 the extension asks the server to check the same login.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeServices, addUser, startApp, extClient } = require('./helpers');

const mkProxy = (s, owner, body) => s.proxies.create(owner, body);

function setup(answer = { ok: true, ms: 120, ip: '203.0.113.7' }) {
    const calls = [];
    const s = makeServices({
        checkProxy: async (p) => {
            calls.push(p);
            return typeof answer === 'function' ? answer(p) : answer;
        }
    });
    const ali = addUser(s, 'ali', { ents: { relayswitch: {} } });
    const bob = addUser(s, 'bob', { ents: { relayswitch: {} } });
    const px = mkProxy(s, ali, { name: 'Spain', scheme: 'http', host: 'proxy.example.com', port: 80, usernameTemplate: 'user-ES-{session}', password: 'pw', sessionStart: 1, sessionEnd: 500 });
    return { s, ali, bob, px, calls };
}

test('the server checks the exact login the browser used, records it and logs why', async () => {
    const { s, ali, px, calls } = setup();
    const r = await s.proxies.recheck(ali, px.id, { username: 'user-ES-337' });
    assert.equal(r.ok, true);
    assert.equal(r.username, 'user-ES-337');
    assert.equal(r.cached, false);
    assert.deepEqual(calls[0], { scheme: 'http', host: 'proxy.example.com', port: 80, username: 'user-ES-337', password: 'pw' });

    const rows = s.proxies.stats({ ownerId: ali.id }, { proxyId: px.id })[px.id].results;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].source, 'server');
    assert.equal(rows[0].ok, true);
    const log = s.proxies.listLogs({ ownerId: ali.id }).find((l) => l.event === 'browser_407_recheck');
    assert.match(log.detail, /user-ES-337.*password 2 chars #3206\) worked.*not counted/);
    assert.ok(!log.detail.includes('pw'), 'the password is never logged');
});

test('a refused login on the server too is recorded as a failure', async () => {
    const { s, ali, px } = setup({ ok: false, error: 'Proxy login failed (407)' });
    const r = await s.proxies.recheck(ali, px.id, { username: 'user-ES-5' });
    assert.equal(r.ok, false);
    assert.equal(r.error, 'Proxy login failed (407)');
    const rows = s.proxies.stats({ ownerId: ali.id }, { proxyId: px.id })[px.id].results;
    assert.equal(rows[0].ok, false);
    assert.equal(rows[0].error, 'Proxy login failed (407)');
    assert.match(s.proxies.listLogs({ ownerId: ali.id }).at(-1).detail, /failed too/);
});

test('only usernames of this proxy are accepted; without one the first session is used', async () => {
    const { s, ali, px, calls } = setup();
    for (const bad of ['someone-else', 'user-ES-0', 'user-ES-501', 'user-FR-3', 'user-ES-3x', 'user-ES-']) {
        await assert.rejects(s.proxies.recheck(ali, px.id, { username: bad }), (e) => e.code === 'validation_error', bad);
    }
    assert.equal(calls.length, 0, 'nothing was sent to the proxy for a bad username');
    const r = await s.proxies.recheck(ali, px.id, {});
    assert.equal(r.username, 'user-ES-1');

    const plain = mkProxy(s, ali, { name: 'Plain', scheme: 'socks5', host: 'h', port: 1080, usernameTemplate: 'fixed.user', password: 'x' });
    assert.equal((await s.proxies.recheck(ali, plain.id, { username: 'fixed.user' })).ok, true);
    await assert.rejects(s.proxies.recheck(ali, plain.id, { username: 'fixed.userX' }), (e) => e.code === 'validation_error');

    const withCountry = mkProxy(s, ali, { name: 'Geo', scheme: 'http', host: 'g', port: 80, usernameTemplate: 'u-{country}-{city}-{session}', password: 'x', country: 'ES', city: 'madrid', sessionStart: 3, sessionEnd: 9 });
    assert.equal((await s.proxies.recheck(ali, withCountry.id, { username: 'u-ES-madrid-4' })).username, 'u-ES-madrid-4');
    await assert.rejects(s.proxies.recheck(ali, withCountry.id, { username: 'u-ES-paris-4' }), (e) => e.code === 'validation_error');
    await assert.rejects(s.proxies.recheck(ali, withCountry.id, { username: 'u-E.-madrid-4' }), (e) => e.code === 'validation_error', 'dots are literal');
});

test('at most one real check per login per minute; other users can not recheck it', async () => {
    const { s, ali, bob, px, calls } = setup();
    await s.proxies.recheck(ali, px.id, { username: 'user-ES-2' });
    const again = await s.proxies.recheck(ali, px.id, { username: 'user-ES-2' });
    assert.equal(again.cached, true);
    assert.equal(calls.length, 1);
    s.clock.advance(61_000);
    assert.equal((await s.proxies.recheck(ali, px.id, { username: 'user-ES-2' })).cached, false);
    assert.equal(calls.length, 2);
    await assert.rejects(s.proxies.recheck(bob, px.id, { username: 'user-ES-2' }), (e) => e.code === 'not_found');
});

test('the extension can call it over HTTP', async () => {
    const { s, px } = setup();
    const { call, close } = await startApp(s);
    try {
        const X = (await call('POST', '/api/v1/auth/login', { body: { username: 'ali', password: 'password-123', client: extClient('relayswitch') } })).json.accessToken;
        const r = await call('POST', `/api/v1/relayswitch/proxies/${px.id}/recheck`, { token: X, body: { username: 'user-ES-9' }, headers: { 'x-client': 'relayswitch/9.9.9' } });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.json.ok, true);
        assert.equal(r.json.ip, '203.0.113.7');
        const bad = await call('POST', `/api/v1/relayswitch/proxies/${px.id}/recheck`, { token: X, body: { username: 'nope' }, headers: { 'x-client': 'relayswitch/9.9.9' } });
        assert.equal(bad.status, 400);
    } finally {
        await close();
    }
});
