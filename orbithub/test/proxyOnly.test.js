'use strict';
// "Only these sites use the proxy": admins pick the mode and the sites, the extension gets them at bootstrap.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeServices, addUser, startApp, extClient } = require('./helpers');

test('only these sites: validated, needs at least one site, sent at bootstrap only in "only" mode', async () => {
    const s = makeServices();
    const admin = addUser(s, 'boss', { role: 'admin' });
    addUser(s, 'ali', { ents: { proxydeck: {} } });
    assert.equal(s.settings.getAll().proxyMode, 'all', 'everything through the proxy by default');
    assert.throws(() => s.settings.update({ proxyMode: 'only' }, admin), (e) => e.code === 'validation_error', 'no sites yet');
    assert.throws(() => s.settings.update({ proxyMode: 'some' }, admin), (e) => e.code === 'validation_error');
    assert.throws(() => s.settings.update({ proxyOnly: ['not a host'] }, admin), (e) => e.code === 'validation_error');
    const v = s.settings.update({ proxyMode: 'only', proxyOnly: ['https://Shop.Example.com/x', '*.api.test', 'shop.example.com'] }, admin);
    assert.equal(v.proxyMode, 'only');
    assert.deepEqual(v.proxyOnly, ['api.test', 'shop.example.com']);
    assert.throws(() => s.settings.update({ proxyOnly: [] }, admin), (e) => e.code === 'validation_error', "can't empty the list in only mode");

    const { call, close } = await startApp(s);
    try {
        const X = (await call('POST', '/api/v1/auth/login', { body: { username: 'ali', password: 'password-123', client: extClient('proxydeck') } })).json.accessToken;
        const boot = () => call('GET', '/api/v1/bootstrap?ext=proxydeck', { token: X, headers: { 'x-client': 'proxydeck/9.9.9' } });
        let b = await boot();
        assert.equal(b.json.proxyMode, 'only');
        assert.deepEqual(b.json.proxyOnly, ['api.test', 'shop.example.com']);
        s.settings.update({ proxyMode: 'all' }, admin);
        b = await boot();
        assert.equal(b.json.proxyMode, 'all');
        assert.deepEqual(b.json.proxyOnly, [], 'the list is kept on the server but not used');
        assert.deepEqual(s.settings.getAll().proxyOnly, ['api.test', 'shop.example.com']);
    } finally {
        await close();
    }
});

test('the iPhone app ("1.0.0+ios") has its own minimum version', async () => {
    const s = makeServices();
    const admin = addUser(s, 'boss', { role: 'admin' });
    addUser(s, 'ali', { ents: { proxydeck: {} } });
    s.settings.update({ minVersion: { proxydeck: '1.0.13' }, iosMinVersion: '1.2.0' }, admin);
    assert.throws(() => s.settings.update({ iosMinVersion: 'x' }, admin), (e) => e.code === 'validation_error');
    const { call, close } = await startApp(s);
    try {
        const login = (version) => call('POST', '/api/v1/auth/login', { body: { username: 'ali', password: 'password-123', client: { ...extClient('proxydeck', 'iphone-1'), version } } });
        assert.equal((await login('1.1.0+ios')).json.code, 'update_required');
        const ok = await login('1.2.0+ios');
        assert.equal(ok.status, 200, 'the extension minimum (1.0.13) does not apply to the app');
        const b = await call('GET', '/api/v1/bootstrap?ext=proxydeck', { token: ok.json.accessToken, headers: { 'x-client': 'proxydeck/1.2.0+ios' } });
        assert.equal(b.status, 200);
        assert.equal((await login('1.0.12')).json.code, 'update_required', 'extensions still use their own minimum');
    } finally {
        await close();
    }
});
