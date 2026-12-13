'use strict';
// A real OrbitHub (in-memory database) with test accounts and proxies that point at the fakes
// (ci/fakes.mjs), for the iOS integration and UI tests.
//
//   node ci/hub.cjs             listens on http://127.0.0.1:47123
//
// Accounts (password "password-123"):
//   ali     ProxyDeck access, 4 proxies
//   nobody  no ProxyDeck access
// Settings: "only these sites" = shop.example.com, api.test; bypass = bank.example.
const path = require('path');
const ROOT = path.join(__dirname, '..', '..', 'orbithub');
const { loadConfig } = require(path.join(ROOT, 'src/config'));
const { openDb } = require(path.join(ROOT, 'src/db'));
const { createServices } = require(path.join(ROOT, 'src/services'));
const { createApp } = require(path.join(ROOT, 'src/web/app'));

const PORT = Number(process.env.HUB_PORT || 47123);
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'password-123';

function seed() {
    const config = {
        ...loadConfig({ NODE_ENV: 'test', APP_SECRET: 'ci-secret-ci-secret-ci-secret-ci-secret-12', PUBLIC_URL: BASE, LOG_LEVEL: 'silent' }),
        dbFile: ':memory:',
        seedsDir: path.join(ROOT, 'test', 'fixtures'),
        downloadsDir: path.join(ROOT, 'test', 'fixtures', 'downloads')
    };
    const db = openDb(':memory:');
    const s = createServices({ db, config, clock: { now: () => Date.now() } });
    const admin = s.users.create({ username: 'boss', password: PASSWORD, role: 'admin', entitlements: [] }, null);
    const ali = s.users.create({ username: 'ali', password: PASSWORD, role: 'user', entitlements: [{ ext: 'proxydeck', expiresAt: null, maxDevices: 50 }] }, null);
    s.users.create({ username: 'nobody', password: PASSWORD, role: 'user', entitlements: [] }, null);
    const proxy = (body) => s.proxies.create(admin, { ownerId: ali.id, country: '', city: '', sessionStart: 1, sessionEnd: 1, ...body });
    proxy({ name: 'Fake HTTP', scheme: 'http', host: '127.0.0.1', port: 18081, usernameTemplate: 'user-session-{session}', password: 'secret', country: 'ES', sessionStart: 1, sessionEnd: 50 });
    proxy({ name: 'Fake SOCKS5', scheme: 'socks5', host: '127.0.0.1', port: 18082, usernameTemplate: 'user', password: 'secret' });
    proxy({ name: 'Fake SOCKS4', scheme: 'socks4', host: '127.0.0.1', port: 18083, usernameTemplate: 'user', password: '' });
    proxy({ name: 'Wrong password', scheme: 'http', host: '127.0.0.1', port: 18081, usernameTemplate: 'user', password: 'nope' });
    s.settings.update({ proxyMode: 'only', proxyOnly: ['shop.example.com', 'api.test'], proxyBypass: ['bank.example'] }, admin);
    return s;
}

const services = seed();
const app = createApp(services);
app.listen(PORT, '127.0.0.1', () => console.log(`hub up: ${BASE}`));
