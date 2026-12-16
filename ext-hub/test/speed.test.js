'use strict';
// Login trace switch (off by default, sent at bootstrap) and gzip.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeServices, addUser, startApp, extClient } = require('./helpers');

test('login trace: off by default, the admin turns it on, the extension gets it at bootstrap', async () => {
    const s = makeServices();
    const admin = addUser(s, 'boss', { role: 'admin' });
    addUser(s, 'ali', { ents: { relayswitch: {} } });
    assert.equal(s.settings.getAll().loginTrace, false);
    const { call, close } = await startApp(s);
    try {
        const X = (await call('POST', '/api/v1/auth/login', { body: { username: 'ali', password: 'password-123', client: extClient('relayswitch') } })).json.accessToken;
        const boot = () => call('GET', '/api/v1/bootstrap?ext=relayswitch', { token: X, headers: { 'x-client': 'relayswitch/9.9.9' } });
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
