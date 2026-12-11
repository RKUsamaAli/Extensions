'use strict';
/** /api/v1/admin — users, entitlements, settings, catalog, site config, audit. Admins only. */
const express = require('express');
const { E } = require('../../lib/errors');
const { isExt } = require('../../lib/util');

function adminRoutes(services) {
    const r = express.Router();
    const { users, settings, configStore, audit } = services;
    const ctx = (req) => ({ ip: req.ip });

    // Each user with counts for the Users page: proxies (own + shared with them) and devices.
    r.get('/users', (_req, res) => {
        const px = services.proxies.countsByUser();
        const dv = services.devices.countsByUser();
        res.json({ items: users.list().map((u) => ({ ...u, proxies: px[u.id] || { own: 0, shared: 0 }, devices: dv[u.id] || { active: 0, total: 0 } })) });
    });
    r.post('/users', (req, res) => {
        const u = users.create(req.body || {}, req.actor, ctx(req));
        res.status(201).json({ item: users.adminUser(u) });
    });
    r.put('/users/:id', (req, res) => res.json({ item: users.adminUser(users.update(req.params.id, req.body || {}, req.actor, ctx(req))) }));
    r.delete('/users/:id', (req, res) => {
        users.remove(req.params.id, req.actor, ctx(req));
        res.json({ ok: true });
    });
    r.post('/users/:id/sign-out', (req, res) => {
        if (!users.get(req.params.id)) throw E.notFound('User not found.');
        users.signOutEverywhere(req.params.id);
        audit.record({ actor: req.actor, action: 'user.sign_out_everywhere', target: req.params.id, ip: req.ip });
        res.json({ ok: true });
    });
    r.put('/users/:id/entitlements', (req, res) => res.json({ items: users.setEntitlements(req.params.id, (req.body || {}).items, req.actor, ctx(req)) }));

    // Webshare: the admin's API key (usage statistics) and links from users to sub-users.
    r.get('/webshare/key', (req, res) => res.json(services.webshare.orgStatus(req.actor)));
    r.put('/webshare/key', async (req, res) => res.json(await services.webshare.setOrgKey(req.actor, (req.body || {}).token)));
    r.delete('/webshare/key', (req, res) => res.json(services.webshare.removeOrgKey(req.actor)));
    r.get('/webshare/failing-sites', async (req, res) => res.json(await services.webshare.failingSites(req.actor, { days: req.query.days })));
    r.get('/webshare/subusers', async (req, res) => res.json({ items: await services.webshare.subusers(req.actor) }));
    r.get('/users/:id/webshare', (req, res) => res.json(services.webshare.linkOf(req.params.id)));
    r.put('/users/:id/webshare', async (req, res) => res.json({ subuser: await services.webshare.linkSubuser(req.actor, req.params.id, (req.body || {}).subuserId ?? null) }));

    r.get('/settings', (_req, res) => res.json({ values: settings.getAll() }));
    r.put('/settings', (req, res) => {
        const body = req.body || {};
        const values = settings.update(body.values || body, req.actor);
        audit.record({ actor: req.actor, action: 'settings.update', detail: body.values || body, ip: req.ip });
        res.json({ values });
    });

    const extParam = (req) => {
        if (!isExt(req.params.ext)) throw E.notFound('Unknown extension.');
        return req.params.ext;
    };
    r.get('/catalog/:ext', (req, res) => {
        const c = configStore.getCatalog(extParam(req));
        if (!c) throw E.notFound('No catalog yet.');
        res.json(c);
    });
    r.put('/catalog/:ext', (req, res) => res.json({ version: configStore.putCatalog(extParam(req), (req.body || {}).data, req.actor, ctx(req)) }));
    r.get('/site-config/:ext', (req, res) => res.json(configStore.getSiteConfig(extParam(req))));
    r.put('/site-config/:ext', (req, res) => res.json(configStore.putSiteConfig(extParam(req), (req.body || {}).config, req.actor, ctx(req))));

    r.get('/audit', (req, res) => res.json({ items: audit.list({ limit: req.query.limit, before: req.query.before }) }));
    r.get('/expiring', (req, res) => res.json({ items: services.expiringSoon(Number(req.query.days) || 7) }));

    return r;
}

module.exports = { adminRoutes };
