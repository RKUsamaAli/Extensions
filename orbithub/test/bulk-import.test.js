'use strict';
// Bulk import: duplicates (skip / update / copy), name series, preview.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeServices, addUser } = require('./helpers');

const line = (u, extra = {}) => ({ host: 'p.webshare.io', port: 80, usernameTemplate: u, password: 'pw-' + u, ...extra });

test('names: username by default, never a repeated host:port', () => {
    const s = makeServices();
    const ali = addUser(s, 'ali', { ents: { proxydeck: {} } });
    const r = s.proxies.bulkCreate(ali, [line('es-1', { name: 'p.webshare.io:80' }), line('es-2'), { host: 'h', port: 1 }]);
    assert.deepEqual(r.items.map((p) => p.name), ['es-1', 'es-2', 'h:1']);
});

test('name series continues after the highest number in use', () => {
    const s = makeServices();
    const ali = addUser(s, 'ali', { ents: { proxydeck: {} } });
    s.proxies.bulkCreate(ali, [line('a'), line('b')], null, { namePattern: 'Spain {n}' });
    s.proxies.create(ali, { name: 'Spain 7', host: 'x', port: 1 });
    const r = s.proxies.bulkCreate(ali, [line('c'), line('d')], null, { namePattern: 'Spain' }); // {n} added at the end
    assert.deepEqual(r.items.map((p) => p.name), ['Spain 8', 'Spain 9']);
});

test('existing proxies: preview marks them; skip, update or copy', () => {
    const s = makeServices();
    const ali = addUser(s, 'ali', { ents: { proxydeck: {} } });
    const first = s.proxies.bulkCreate(ali, [line('es-1'), line('es-2')], null, { namePattern: 'ES {n}' }).items;
    const paste = [line('es-1', { password: 'new' }), line('es-3'), line('es-3')];

    const pv = s.proxies.previewBulk(ali, paste, null, { onExisting: 'skip' });
    assert.deepEqual(pv.items.map((i) => `${i.reason}:${i.action}`), ['exists:skip', 'new:add', 'repeat:skip']);
    assert.equal(pv.items[0].existingName, 'ES 1');
    assert.equal(s.proxies.list({ ownerId: ali.id }).length, 2, 'preview saves nothing');

    const up = s.proxies.bulkCreate(ali, paste, null, { onExisting: 'update', namePattern: 'ES {n}' });
    assert.deepEqual([up.added, up.updated, up.skipped], [1, 1, 1]);
    const es1 = s.proxies.list({ ownerId: ali.id }).find((p) => p.id === first[0].id);
    assert.equal(es1.password, 'new', 'update changes the login');
    assert.equal(es1.name, 'ES 1', 'and keeps the name');
    assert.equal(s.proxies.list({ ownerId: ali.id }).length, 3);
    assert.ok(s.proxies.list({ ownerId: ali.id }).some((p) => p.name === 'ES 3'));

    const cp = s.proxies.bulkCreate(ali, [line('es-1')], null, { onExisting: 'copy' });
    assert.equal(cp.added, 1, 'copy adds it again');
    assert.equal(s.proxies.list({ ownerId: ali.id }).length, 4);
    assert.throws(() => s.proxies.bulkCreate(ali, [line('z')], null, { onExisting: 'nope' }));
});
