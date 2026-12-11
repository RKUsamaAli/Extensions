'use strict';
// Sites that skip the proxy: admins keep the list, RelaySwitch gets it at bootstrap.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeServices, addUser, startApp, extClient } = require('./helpers');

test('sites that skip the proxy: cleaned, validated, sent to RelaySwitch', async () => {
    const s = makeServices();
    const admin = addUser(s, 'boss', { role: 'admin' });
    addUser(s, 'ali', { ents: { relayswitch: {} } });
    const v = s.settings.update({ proxyBypass: ['https://Bad.Example.com/path', '*.cdn.test', 'bad.example.com', ''] }, admin);
    assert.deepEqual(v.proxyBypass, ['bad.example.com', 'cdn.test']);
    assert.throws(() => s.settings.update({ proxyBypass: ['not a host'] }, admin), (e) => e.code === 'validation_error');
    assert.deepEqual(s.settings.getAll().proxyBypass, ['bad.example.com', 'cdn.test'], 'a bad list changes nothing');
    assert.equal(s.settings.getAll().logRetentionDays, 90, 'other settings keep their defaults');

    const { call, close } = await startApp(s);
    try {
        const X = (await call('POST', '/api/v1/auth/login', { body: { username: 'ali', password: 'password-123', client: extClient('relayswitch') } })).json.accessToken;
        const b = await call('GET', '/api/v1/bootstrap?ext=relayswitch', { token: X, headers: { 'x-client': 'relayswitch/9.9.9' } });
        assert.equal(b.status, 200);
        assert.deepEqual(b.json.proxyBypass, ['bad.example.com', 'cdn.test']);
    } finally {
        await close();
    }
});
