'use strict';
// One proxy for several users: the owner plus everyone it is shared with.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeServices, addUser, adminOf, mkProxy, startApp, extClient } = require('./helpers');
const { scopeFor } = require('../src/services/ownership');

const codeOf = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test('a shared proxy is seen, checked and scored by every user it is shared with', async () => {
    const s = makeServices();
    const ali = addUser(s, 'ali', { ents: { proxydeck: {} } });
    const sara = addUser(s, 'sara', { ents: { proxydeck: {} } });
    const omar = addUser(s, 'omar', { ents: { proxydeck: {} } });
    const admin = adminOf(s);
    const p = mkProxy(s, ali, { name: 'ES 1', host: 'p.webshare.io', port: 80, password: 'pw' });
    assert.equal(s.proxies.list(scopeFor(sara)).length, 0);

    const shared = s.proxies.setShares(admin, p.id, [sara.id, ali.id]);
    assert.deepEqual(shared.sharedWith.map((u) => u.username), ['sara'], 'the owner is never in the list');
    assert.deepEqual(s.proxies.list(scopeFor(sara)).map((x) => x.name), ['ES 1']);
    assert.equal(s.proxies.list(scopeFor(sara))[0].password, 'pw', 'the extension gets the login');
    assert.equal(s.proxies.count(scopeFor(sara)), 1);
    assert.equal(s.proxies.list(scopeFor(omar)).length, 0, 'not shared with omar');

    // Both users' checks count for the one proxy.
    assert.equal(s.proxies.addChecks(sara, [{ proxyId: p.id, ok: true, ms: 100 }]), 1);
    assert.equal(s.proxies.addChecks(ali, [{ proxyId: p.id, ok: false }]), 1);
    assert.equal(s.proxies.addChecks(omar, [{ proxyId: p.id, ok: true }]), 0, 'not his');
    assert.equal(s.proxies.stats(scopeFor(sara))[p.id].results.length, 2);
    assert.equal(s.proxies.page(scopeFor(sara), { limit: 10 }).items[0].score.samples, 2);

    // Users only use it.
    assert.equal(codeOf(() => s.proxies.update(sara, p.id, { host: 'x', port: 1 })), 'forbidden');
    assert.equal(codeOf(() => s.proxies.setShares(ali, p.id, [omar.id])), 'forbidden');
    assert.equal(codeOf(() => s.proxies.shareMany(sara, [p.id], [omar.id])), 'forbidden');

    // Bulk share / unshare and counts per user.
    assert.deepEqual(s.proxies.shareMany(admin, [p.id], [omar.id, sara.id], 'share'), { changed: 1 });
    assert.deepEqual(s.proxies.countsByUser()[omar.id], { own: 0, shared: 1 });
    assert.deepEqual(s.proxies.countsByUser()[ali.id], { own: 1, shared: 0 });
    assert.deepEqual(s.proxies.shareMany(admin, [p.id], [sara.id], 'unshare'), { changed: 1 });
    assert.equal(s.proxies.list(scopeFor(sara)).length, 0);

    // Edit once -> everyone gets it; deleting a user removes their shares.
    s.proxies.update(admin, p.id, { name: 'ES 1', host: 'p.webshare.io', port: 80, password: 'new' });
    assert.equal(s.proxies.list(scopeFor(omar))[0].password, 'new');
    s.users.remove(omar.id, admin);
    assert.equal(s.db.prepare('SELECT COUNT(*) FROM proxy_shares').pluck().get(), 0);
});

test('bulk add can share every imported proxy; HTTP share routes and user counts', async () => {
    const s = makeServices();
    const ali = addUser(s, 'ali', { ents: { proxydeck: {} } });
    const sara = addUser(s, 'sara', { ents: { proxydeck: {} } });
    const admin = adminOf(s);
    const r = s.proxies.bulkCreate(admin, [{ host: 'h', port: 1, usernameTemplate: 'a' }, { host: 'h', port: 1, usernameTemplate: 'b' }], ali.id, { shareWith: [sara.id] });
    assert.equal(r.added, 2);
    assert.equal(s.proxies.list(scopeFor(sara)).length, 2);

    const app = await startApp(s);
    try {
        const login = async (username, client) => (await app.call('POST', '/api/v1/auth/login', { body: { username, password: 'password-123', client } })).json.accessToken;
        const A = await login('root-admin', { kind: 'panel' });
        const S = await login('sara', { kind: 'panel' });
        const id = r.items[0].id;
        assert.equal((await app.call('PUT', `/api/v1/proxydeck/proxies/${id}/shares`, { token: S, body: { userIds: [] } })).status, 403);
        const put = await app.call('PUT', `/api/v1/proxydeck/proxies/${id}/shares`, { token: A, body: { userIds: [] } });
        assert.deepEqual(put.json.item.sharedWith, []);
        assert.equal((await app.call('POST', '/api/v1/proxydeck/proxies/shares', { token: A, body: { ids: [id], userIds: [sara.id], action: 'share' } })).json.changed, 1);
        // Sara's extension gets both shared proxies.
        const X = await login('sara', extClient('proxydeck', 'sara-phone'));
        assert.equal((await app.call('GET', '/api/v1/proxydeck/proxies', { token: X })).json.items.length, 2);
        const users = (await app.call('GET', '/api/v1/admin/users', { token: A })).json.items;
        const su = users.find((u) => u.username === 'sara');
        assert.deepEqual(su.proxies, { own: 0, shared: 2 });
        assert.deepEqual(su.devices, { active: 1, total: 1 });
    } finally {
        await app.close();
    }
});

test('a user does not see who else a proxy is shared with', async () => {
    const s = makeServices();
    const ali = addUser(s, 'ali', { ents: { proxydeck: {} } });
    const sara = addUser(s, 'sara', { ents: { proxydeck: {} } });
    const omar = addUser(s, 'omar', { ents: { proxydeck: {} } });
    const p = mkProxy(s, ali, { host: 'h', port: 1 });
    s.proxies.setShares(adminOf(s), p.id, [sara.id, omar.id]);
    const app = await startApp(s);
    try {
        const tok = (await app.call('POST', '/api/v1/auth/login', { body: { username: 'sara', password: 'password-123', client: { kind: 'panel' } } })).json.accessToken;
        const pg = (await app.call('GET', '/api/v1/proxydeck/proxies?limit=10', { token: tok })).json;
        assert.equal(pg.items.length, 1);
        assert.deepEqual(pg.items[0].sharedWith, [], 'no other usernames for a user');
        const A = (await app.call('POST', '/api/v1/auth/login', { body: { username: 'root-admin', password: 'password-123', client: { kind: 'panel' } } })).json.accessToken;
        assert.equal((await app.call('GET', '/api/v1/proxydeck/proxies?limit=10&owner=all', { token: A })).json.items[0].sharedWith.length, 2);
    } finally {
        await app.close();
    }
});
