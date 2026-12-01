'use strict';
// ENABLED_EXTS: a server that offers only some extensions (e.g. a ProxyDeck-only customer).
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeServices, addUser, extClient, startApp } = require('./helpers');
const { loadConfig } = require('../src/config');
const { exts, setEnabledExts } = require('../src/lib/util');

const PW = 'password-123';

test('ENABLED_EXTS is read from the environment; empty or unknown = all', () => {
    assert.deepEqual(loadConfig({ APP_SECRET: 'x'.repeat(32), ENABLED_EXTS: 'proxydeck, nope' }).enabledExts, ['proxydeck', 'nope']);
    assert.deepEqual(setEnabledExts(['proxydeck', 'nope']), ['proxydeck']);
    assert.deepEqual(setEnabledExts(['nope']), ['citamate', 'proxydeck']);
    assert.deepEqual(setEnabledExts([]), ['citamate', 'proxydeck']);
});

test('a ProxyDeck-only server hides CitaMate everywhere', async () => {
    const s = makeServices({ enabledExts: ['proxydeck'] });
    try {
        assert.deepEqual(exts(), ['proxydeck']);
        const admin = addUser(s, 'boss', { role: 'admin' });
        assert.equal(codeOf(() => addUser(s, 'cm', { ents: { citamate: {} } })), 'validation_error', 'CitaMate access cannot be granted');
        const ali = addUser(s, 'ali', { ents: { proxydeck: {} } });
        // A row for a switched-off extension (e.g. from before) is kept but not shown or used.
        s.db.prepare("INSERT INTO entitlements (id, user_id, ext, expires_at, max_devices, created_at, updated_at) VALUES ('x', ?, 'citamate', NULL, 1, 0, 0)").run(ali.id);
        assert.deepEqual(s.users.entitlementsOf(ali).map((e) => e.ext), ['proxydeck']);
        assert.deepEqual(s.users.entitlementsOf(admin).map((e) => e.ext), ['proxydeck']);
        s.users.setEntitlements(ali.id, [{ ext: 'proxydeck', maxDevices: 2 }], admin);
        assert.equal(s.db.prepare("SELECT COUNT(*) n FROM entitlements WHERE user_id = ? AND ext = 'citamate'").get(ali.id).n, 1, 'saving keeps the hidden row');

        const app = await startApp(s);
        try {
            const call = app.call;
            const cm = await call('POST', '/api/v1/auth/login', { body: { username: 'ali', password: PW, client: extClient('citamate') } });
            assert.equal(cm.status, 400, 'CitaMate cannot sign in');
            const pd = await call('POST', '/api/v1/auth/login', { body: { username: 'ali', password: PW, client: extClient('proxydeck') } });
            assert.equal(pd.status, 200);
            const P = (await call('POST', '/api/v1/auth/login', { body: { username: 'boss', password: PW, client: { kind: 'panel' } } })).json;
            assert.equal((await call('GET', '/api/v1/citamate/profiles', { token: P.accessToken })).json.code, 'not_found');
            assert.equal((await call('GET', '/api/v1/proxydeck/proxies', { token: P.accessToken })).status, 200);
            const me = await call('GET', '/api/v1/auth/me', { token: P.accessToken });
            assert.deepEqual(me.json.exts, ['proxydeck'], 'the panel learns which extensions to show');
            const pub = await call('GET', '/api/v1/public/downloads');
            assert.deepEqual(pub.json.exts, ['proxydeck']);
            assert.ok(pub.json.items.length > 0 && pub.json.items.every((i) => i.ext === 'proxydeck'), 'only ProxyDeck zips are listed');
            assert.equal((await call('GET', '/api/v1/admin/catalog/citamate', { token: P.accessToken })).json.code, 'not_found');
        } finally {
            await app.close();
        }
    } finally {
        setEnabledExts([]);
    }
});

function codeOf(fn) {
    try {
        fn();
    } catch (e) {
        return e.code;
    }
    return null;
}
