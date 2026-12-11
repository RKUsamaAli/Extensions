'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeServices, addUser } = require('./helpers');
const { scopeFor } = require('../src/services/ownership');
const { parseAnswer } = require('../src/services/ipReputation');

test('proxycheck.io answers are read (v3 booleans, v2 yes/no)', () => {
    const v3 = { status: 'ok', '1.2.3.4': { network: { type: 'Hosting', provider: 'Example Hosting' }, detections: { proxy: true, vpn: false, risk: 66 } } };
    assert.deepEqual(parseAnswer(v3, '1.2.3.4'), { risk: 66, flags: ['proxy', 'hosting'], type: 'Hosting', provider: 'Example Hosting' });
    const v2 = { status: 'ok', '5.6.7.8': { proxy: 'no', type: 'Residential', risk: '3', provider: 'ISP' } };
    assert.deepEqual(parseAnswer(v2, '5.6.7.8'), { risk: 3, flags: [], type: 'Residential', provider: 'ISP' });
    assert.equal(parseAnswer({ status: 'ok' }, '9.9.9.9'), null);
});

test('IP reputation: off by default, then looked up once per IP and cached for 24 h', async () => {
    const calls = [];
    const fetchImpl = async (url) => {
        calls.push(url);
        const ip = decodeURIComponent(url.split('/v3/')[1].split('?')[0]);
        return { ok: true, status: 200, json: async () => ({ status: 'ok', [ip]: { network: { type: 'Residential' }, detections: { risk: 10 } } }) };
    };
    const s = makeServices({ ipReputationFetch: fetchImpl });
    const admin = addUser(s, 'boss', { role: 'admin' });
    const p = s.proxies.create(admin, { host: 'h', port: 80 });
    s.proxies.addChecks(admin, [{ proxyId: p.id, ok: true, ms: 200, ip: '1.2.3.4' }]);
    const scope = scopeFor(admin);

    assert.equal(s.proxies.page(scope).items[0].reputation, undefined, 'off by default');
    await s.ipReputation.idle();
    assert.equal(calls.length, 0, 'no lookups while off');

    s.settings.update({ ipReputation: true }, admin);
    assert.equal(s.proxies.page(scope).items[0].reputation, undefined, 'looked up in the background');
    await s.ipReputation.idle();
    assert.equal(calls.length, 1);
    assert.ok(calls[0].startsWith('https://proxycheck.io/v3/1.2.3.4'));
    assert.deepEqual(s.proxies.page(scope).items[0].reputation, { risk: 10, flags: [], type: 'Residential', provider: null, checkedAt: s.clock.now() });
    const stats = s.proxies.stats(scope);
    assert.equal(s.proxies.ipInfoFor(stats)['1.2.3.4'].risk, 10, 'also sent with the check history');
    await s.ipReputation.idle();
    assert.equal(calls.length, 1, 'cached');

    s.clock.advance(25 * 3600 * 1000);
    assert.ok(s.proxies.page(scope).items[0].reputation, 'old record still shown while it refreshes');
    await s.ipReputation.idle();
    assert.equal(calls.length, 2, 'refreshed after 24 h');
});

test('IP reputation: a refused lookup (daily limit) pauses lookups', async () => {
    let n = 0;
    const fetchImpl = async () => { n++; return { ok: false, status: 429, json: async () => ({ status: 'denied', message: 'queries exhausted' }) }; };
    const s = makeServices({ ipReputationFetch: fetchImpl });
    const admin = addUser(s, 'boss', { role: 'admin' });
    s.settings.update({ ipReputation: true }, admin);
    assert.deepEqual(s.ipReputation.forIps(['1.1.1.1', '2.2.2.2', 'not-an-ip']), {});
    await s.ipReputation.idle();
    assert.equal(n, 1, 'stops after the first refusal');
});
