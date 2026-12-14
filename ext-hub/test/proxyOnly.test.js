'use strict';
// "Only these sites use the proxy": admins pick the mode and the sites, the extension gets them at bootstrap.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeServices, addUser, startApp, extClient } = require('./helpers');

test('only these sites: validated, needs at least one site, sent at bootstrap only in "only" mode', async () => {
    const s = makeServices();
    const admin = addUser(s, 'boss', { role: 'admin' });
    addUser(s, 'ali', { ents: { relayswitch: {} } });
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
        const X = (await call('POST', '/api/v1/auth/login', { body: { username: 'ali', password: 'password-123', client: extClient('relayswitch') } })).json.accessToken;
        const boot = () => call('GET', '/api/v1/bootstrap?ext=relayswitch', { token: X, headers: { 'x-client': 'relayswitch/9.9.9' } });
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
