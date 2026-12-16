'use strict';
// Login trace switch (off by default, sent at bootstrap) and gzip.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeServices, addUser, startApp, extClient } = require('./helpers');

test('login trace: off by default, the admin turns it on, the extension gets it at bootstrap', async () => {
    const s = makeServices();
    const admin = addUser(s, 'boss', { role: 'admin' });
    addUser(s, 'ali', { ents: { proxydeck: {} } });
    assert.equal(s.settings.getAll().loginTrace, false);
    const { call, close } = await startApp(s);
    try {
        const X = (await call('POST', '/api/v1/auth/login', { body: { username: 'ali', password: 'password-123', client: extClient('proxydeck') } })).json.accessToken;
        const boot = () => call('GET', '/api/v1/bootstrap?ext=proxydeck', { token: X, headers: { 'x-client': 'proxydeck/9.9.9' } });
        assert.equal((await boot()).json.loginTrace, false);
        assert.equal(s.settings.update({ loginTrace: 1 }, admin).loginTrace, true);
        assert.equal((await boot()).json.loginTrace, true);
        s.settings.update({ loginTrace: false }, admin);
        assert.equal((await boot()).json.loginTrace, false);
    } finally {
        await close();
    }
});

test('answers are gzipped when the client accepts it', async () => {
    const s = makeServices();
    const { base, close } = await startApp(s);
    try {
        const r = await fetch(base + '/', { headers: { 'accept-encoding': 'gzip' } });
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('content-encoding'), 'gzip');
    } finally {
        await close();
    }
});

test('the extension gets scores with the proxies, and only "unchanged" when nothing changed', async () => {
    const s = makeServices();
    const ali = addUser(s, 'ali', { ents: { proxydeck: {} } });
    const boss = addUser(s, 'boss2', { role: 'admin' });
    const px = s.proxies.create(boss, { name: 'Spain', scheme: 'http', host: 'proxy.example.com', port: 80, usernameTemplate: 'u', password: 'pw', ownerId: ali.id });
    const { call, close } = await startApp(s);
    try {
        const X = (await call('POST', '/api/v1/auth/login', { body: { username: 'ali', password: 'password-123', client: extClient('proxydeck') } })).json.accessToken;
        const get = (q) => call('GET', '/api/v1/proxydeck/proxies' + q, { token: X, headers: { 'x-client': 'proxydeck/9.9.9' } });
        // Old clients (no scores=1) get the plain list.
        assert.deepEqual(Object.keys((await get('')).json), ['items']);
        const first = (await get('?scores=1')).json;
        assert.equal(first.items.length, 1);
        assert.deepEqual(first.scores, { [px.id]: { v: null } });
        assert.ok(first.version);
        const same = (await get('?scores=1&v=' + first.version)).json;
        assert.deepEqual(same, { unchanged: true, version: first.version });
        // A new check changes the score, so the list is sent again.
        s.proxies.addChecks(ali, [{ proxyId: px.id, t: s.clock.now(), ok: true, ms: 200, ip: '203.0.113.7', source: 'use' }]);
        const after = (await get('?scores=1&v=' + first.version)).json;
        assert.equal(after.unchanged, undefined);
        assert.equal(after.scores[px.id].v, 100);
        assert.notEqual(after.version, first.version);
    } finally {
        await close();
    }
});
