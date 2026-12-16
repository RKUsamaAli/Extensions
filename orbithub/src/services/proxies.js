'use strict';
/**
 * ProxyDeck proxies, their check history (scores) and ProxyDeck logs.
 * Proxy passwords are encrypted at rest and returned in clear only to owner / admin.
 */
const { newId, isId } = require('../lib/ids');
const { E } = require('../lib/errors');
const { str, clampInt } = require('../lib/util');
const { scopeSql, createdSql, assertCanTouch, ownerForCreate, ownerForUpdate } = require('./ownership');
const { scoreOf, scoreBand, SCORE_WINDOW } = require('../lib/score');
const { checkProxy: defaultCheckProxy, renderUsername, passwordTag } = require('../lib/proxyCheck');

const SCHEMES = ['http', 'https', 'socks4', 'socks5'];
const MAX_BULK = 1000;
const MAX_POST = 500;
const CHECKS_PER_PROXY = 50;
const HOST_RE = /^[A-Za-z0-9.\-:[\]_]+$/;

/** -> { value, fields }. `password` undefined = keep the stored one (on update). */
function normalizeProxy(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const fields = {};
    const v = {
        name: str(src.name, 200),
        scheme: str(src.scheme || 'http', 10).toLowerCase(),
        host: str(src.host, 255),
        port: Number(src.port),
        usernameTemplate: str(src.usernameTemplate, 500),
        password: src.password === undefined ? undefined : str(src.password, 500),
        country: str(src.country, 60),
        city: str(src.city, 100),
        sessionStart: src.sessionStart === undefined || src.sessionStart === '' ? 1 : Number(src.sessionStart),
        sessionEnd: src.sessionEnd === undefined || src.sessionEnd === '' ? 1000 : Number(src.sessionEnd)
    };
    if (!SCHEMES.includes(v.scheme)) fields.scheme = 'Choose http, https, socks4 or socks5.';
    if (!v.host) fields.host = 'Enter the server address.';
    else if (!HOST_RE.test(v.host)) fields.host = 'Use only the host name or IP address.';
    if (!Number.isInteger(v.port) || v.port < 1 || v.port > 65535) fields.port = 'Enter a port between 1 and 65535.';
    if (!Number.isInteger(v.sessionStart) || v.sessionStart < 0) fields.sessionStart = 'Enter a whole number.';
    if (!Number.isInteger(v.sessionEnd) || v.sessionEnd < 0) fields.sessionEnd = 'Enter a whole number.';
    else if (Number.isInteger(v.sessionStart) && v.sessionEnd < v.sessionStart) fields.sessionEnd = 'Must be at least the start.';
    return { value: v, fields };
}

/** Changing proxies (add, edit, delete, on/off, sharing) is for admins; users only use them. */
function assertAdmin(actor) {
    if (!actor || actor.role !== 'admin') throw E.forbidden('Only an admin can add or change proxies.');
}

/** Proxies a scope may see: its owner's, plus those shared with that user. Admin "all": everything. */
function visibleSql(scope, alias = 'x') {
    if (!scope.ownerId) return { where: '1 = 1', params: [] };
    return { where: `(${alias}.owner_id = ? OR ${alias}.id IN (SELECT proxy_id FROM proxy_shares WHERE user_id = ?))`, params: [scope.ownerId, scope.ownerId] };
}

function createProxies({ db, clock, cipher, users, ipReputation = null, checkProxy = defaultCheckProxy }) {
    const sharesOf = db.prepare('SELECT s.user_id AS id, u.username FROM proxy_shares s JOIN users u ON u.id = s.user_id WHERE s.proxy_id = ? ORDER BY u.username COLLATE NOCASE');
    /** May this user use the proxy (see it, check it)? */
    const canUse = (actor, row) =>
        !!row && (actor.role === 'admin' || row.owner_id === actor.id || !!db.prepare('SELECT 1 FROM proxy_shares WHERE proxy_id = ? AND user_id = ?').get(row.id, actor.id));
    const sel = 'SELECT x.*, u.username AS owner_name, cb.username AS created_by_name FROM proxies x JOIN users u ON u.id = x.owner_id LEFT JOIN users cb ON cb.id = x.created_by';

    function shape(r) {
        return {
            id: r.id,
            name: r.name,
            scheme: r.scheme,
            host: r.host,
            port: r.port,
            usernameTemplate: r.username_template,
            password: cipher.decrypt(r.password_enc) ?? '',
            country: r.country,
            city: r.city,
            sessionStart: r.session_start,
            sessionEnd: r.session_end,
            ownerId: r.owner_id,
            ownerName: r.owner_name ?? null,
            enabled: r.enabled === undefined || r.enabled === null ? true : !!r.enabled,
            createdBy: r.created_by ?? null,
            createdByName: r.created_by_name ?? null,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
            sharedWith: sharesOf.all(r.id)
        };
    }

    const get = (id) => (isId(id) ? db.prepare(`${sel} WHERE x.id = ?`).get(id) || null : null);

    /** enabledOnly: what ProxyDeck gets – switched-off proxies stay in the panel only. */
    function list(scope, { enabledOnly = false } = {}) {
        const s = visibleSql(scope, 'x');
        const c = createdSql(scope, 'x');
        const on = enabledOnly ? ' AND x.enabled = 1' : '';
        return db.prepare(`${sel} WHERE ${s.where}${c.where}${on} ORDER BY x.name COLLATE NOCASE, x.host, x.id`).all(...s.params, ...c.params).map(shape);
    }

    function insert(ownerId, v, actor) {
        const t = clock.now();
        const id = newId();
        db.prepare(
            `INSERT INTO proxies (id, owner_id, name, scheme, host, port, username_template, password_enc, country, city, session_start, session_end, created_at, created_by, updated_at, updated_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(id, ownerId, v.name, v.scheme, v.host, v.port, v.usernameTemplate, cipher.encrypt(v.password ?? ''), v.country, v.city, v.sessionStart, v.sessionEnd, t, actor.id, t, actor.id);
        return id;
    }

    function create(actor, body) {
        assertAdmin(actor);
        const ownerId = ownerForCreate(actor, body && body.ownerId, users);
        const { value, fields } = normalizeProxy(body);
        if (Object.keys(fields).length) throw E.validation(fields);
        const id = insert(ownerId, value, actor);
        if (body && Array.isArray(body.shareWith)) return setShares(actor, id, body.shareWith);
        return shape(get(id));
    }

    const dupKey = (v) => `${String(v.host).toLowerCase()}|${v.port}|${v.usernameTemplate}`;
    const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    /** "Spain {n}" (or "Spain", which becomes "Spain {n}") -> { pattern, re } or null. */
    function seriesOf(namePattern) {
        let pattern = str(namePattern, 120);
        if (!pattern) return null;
        if (!pattern.includes('{n}')) pattern += ' {n}';
        const [before, ...rest] = pattern.split('{n}');
        return { pattern, re: new RegExp(`^${escapeRe(before)}(\\d+)${escapeRe(rest.join('{n}'))}$`, 'i') };
    }

    /**
     * What a bulk import will do, line by line, without saving anything.
     *   onExisting  'skip' | 'update' | 'copy' – for a proxy that already exists for this owner
     *               (same host, port and username). Default 'copy' = add everything (old behaviour).
     *   namePattern 'Spain {n}' names new proxies Spain 1, Spain 2 … after the highest number in use.
     *               Empty: the name given on the line, else the username, else host:port.
     * -> { ownerId, plan: [{ action: 'add'|'update'|'skip', reason, existingId, existingName, value }], counts }
     */
    function planBulk(actor, items, ownerIdInput, { onExisting = 'copy', namePattern = '' } = {}) {
        assertAdmin(actor);
        if (!Array.isArray(items)) throw E.badRequest('items must be an array');
        if (items.length > MAX_BULK) throw E.badRequest(`At most ${MAX_BULK} items per request.`);
        if (!['skip', 'update', 'copy'].includes(onExisting)) throw E.validation({ onExisting: 'Choose skip, update or copy.' });
        const ownerId = ownerForCreate(actor, ownerIdInput, users);
        const fields = {};
        const values = items.map((it, i) => {
            const r = normalizeProxy(it);
            for (const [k, m] of Object.entries(r.fields)) fields[`items.${i}.${k}`] = m;
            return r.value;
        });
        if (Object.keys(fields).length) throw E.validation(fields);

        const mine = db.prepare('SELECT id, name, host, port, username_template FROM proxies WHERE owner_id = ?').all(ownerId);
        const existing = new Map(mine.map((r) => [dupKey({ host: r.host, port: r.port, usernameTemplate: r.username_template }), r]));
        const series = seriesOf(namePattern);
        let next = 1;
        if (series) {
            for (const r of mine) {
                const m = series.re.exec(r.name || '');
                if (m) next = Math.max(next, Number(m[1]) + 1);
            }
        }
        const seen = new Set();
        const plan = values.map((v) => {
            const key = dupKey(v);
            const found = existing.get(key) || null;
            const repeat = seen.has(key);
            seen.add(key);
            let action = 'add';
            let reason = 'new';
            if (repeat) {
                // The same line twice in one paste: only the first one counts.
                reason = 'repeat';
                action = onExisting === 'copy' ? 'add' : 'skip';
            } else if (found) {
                reason = 'exists';
                action = onExisting === 'copy' ? 'add' : onExisting;
            }
            const value = { ...v };
            if (action === 'add') {
                const server = `${v.host}:${v.port}`;
                if (series) value.name = series.pattern.split('{n}').join(String(next++));
                else if (!v.name || v.name === server) value.name = v.usernameTemplate || server;
            }
            return { action, reason, existingId: found ? found.id : null, existingName: found ? found.name : null, value };
        });
        const counts = { add: 0, update: 0, skip: 0 };
        for (const p of plan) counts[p.action]++;
        return { ownerId, plan, counts };
    }

    /** Preview for the panel: the plan without passwords. */
    function previewBulk(actor, items, ownerIdInput, opts) {
        const { plan, counts } = planBulk(actor, items, ownerIdInput, opts);
        return {
            counts,
            items: plan.map((p) => ({
                action: p.action,
                reason: p.reason,
                existingId: p.existingId,
                existingName: p.existingName,
                name: p.action === 'add' ? p.value.name : p.existingName || '',
                scheme: p.value.scheme,
                host: p.value.host,
                port: p.value.port,
                usernameTemplate: p.value.usernameTemplate,
                country: p.value.country
            }))
        };
    }

    /** Saves a bulk import (see planBulk). -> { items (added + updated), added, updated, skipped } */
    function bulkCreate(actor, items, ownerIdInput, opts) {
        const { ownerId, plan, counts } = planBulk(actor, items, ownerIdInput, opts);
        const t = clock.now();
        const ids = db.transaction(() => {
            const out = [];
            for (const p of plan) {
                if (p.action === 'add') out.push(insert(ownerId, p.value, actor));
                else if (p.action === 'update') {
                    const v = p.value;
                    const row = get(p.existingId);
                    // New login and details; name, on/off and check history stay.
                    db.prepare(
                        `UPDATE proxies SET scheme = ?, password_enc = ?, country = ?, city = ?, updated_at = ?, updated_by = ? WHERE id = ?`
                    ).run(v.scheme, v.password === undefined ? row.password_enc : cipher.encrypt(v.password), v.country || row.country, v.city || row.city, t, actor.id, p.existingId);
                    out.push(p.existingId);
                }
            }
            return out;
        })();
        // "Also share with": every imported proxy (new and updated) goes to these users too.
        if (opts && Array.isArray(opts.shareWith) && opts.shareWith.length && ids.length) shareMany(actor, ids, opts.shareWith, 'share');
        return { items: ids.map((id) => shape(get(id))), added: counts.add, updated: counts.update, skipped: counts.skip };
    }

    function update(actor, id, body) {
        assertAdmin(actor);
        const row = get(id);
        assertCanTouch(actor, row, 'Proxy');
        const { value: v, fields } = normalizeProxy(body);
        if (Object.keys(fields).length) throw E.validation(fields);
        const newOwner = ownerForUpdate(actor, row, body && body.ownerId, users);
        const t = clock.now();
        const pw = v.password === undefined ? row.password_enc : cipher.encrypt(v.password);
        db.transaction(() => {
            db.prepare(
                `UPDATE proxies SET name = ?, scheme = ?, host = ?, port = ?, username_template = ?, password_enc = ?, country = ?, city = ?,
                     session_start = ?, session_end = ?, owner_id = COALESCE(?, owner_id), updated_at = ?, updated_by = ? WHERE id = ?`
            ).run(v.name, v.scheme, v.host, v.port, v.usernameTemplate, pw, v.country, v.city, v.sessionStart, v.sessionEnd, newOwner, t, actor.id, id);
            // The check history follows the proxy to its new owner.
            if (newOwner) db.prepare('UPDATE proxy_checks SET owner_id = ? WHERE proxy_id = ?').run(newOwner, id);
        })();
        if (body && Array.isArray(body.shareWith)) return setShares(actor, id, body.shareWith);
        return shape(get(id));
    }

    function remove(actor, id) {
        assertAdmin(actor);
        const row = get(id);
        assertCanTouch(actor, row, 'Proxy');
        db.prepare('DELETE FROM proxies WHERE id = ?').run(id); // checks cascade
    }

    function count(scope) {
        const s = visibleSql(scope, 'x');
        return db.prepare(`SELECT COUNT(*) FROM proxies x WHERE ${s.where}`).pluck().get(...s.params);
    }

    // ------------------------------------------------------------- checks ----
    /** Stores check results; proxies the caller may not touch are skipped. */
    function addChecks(actor, items, { fromServer = false } = {}) {
        if (!Array.isArray(items)) throw E.badRequest('items must be an array');
        if (items.length > MAX_POST) throw E.badRequest(`At most ${MAX_POST} items per request.`);
        const owners = new Map();
        const ownerOf = (pid) => {
            if (!owners.has(pid)) {
                const r = isId(pid) ? db.prepare('SELECT id, owner_id FROM proxies WHERE id = ?').get(pid) : null;
                owners.set(pid, canUse(actor, r) ? r.owner_id : null);
            }
            return owners.get(pid);
        };
        const ins = db.prepare('INSERT OR IGNORE INTO proxy_checks (id, owner_id, proxy_id, client_id, t, ok, ms, ip, error, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        const now = clock.now();
        let saved = 0;
        db.transaction(() => {
            for (const it of items) {
                if (!it || typeof it !== 'object') continue;
                const owner = ownerOf(it.proxyId);
                if (!owner) continue;
                const t = Number(it.t);
                saved += ins.run(
                    newId(),
                    owner,
                    it.proxyId,
                    str(it.id, 100) || null,
                    Number.isFinite(t) && t > 0 ? Math.floor(t) : now,
                    it.ok ? 1 : 0,
                    Number.isFinite(Number(it.ms)) && it.ms !== null && it.ms !== undefined ? Math.max(0, Math.round(Number(it.ms))) : null,
                    str(it.ip, 64) || null,
                    str(it.error, 500) || null,
                    fromServer ? 'server' : it.source === 'use' ? 'use' : 'test',
                    now
                ).changes;
            }
        })();
        return saved;
    }

    /** -> { [proxyId]: { results: [...] } }, last `perProxy` per proxy (default 50), oldest -> newest. */
    function stats(scope, { proxyId, perProxy = CHECKS_PER_PROXY } = {}) {
        // Checks of every proxy the scope can see (shared ones included, whoever checked them).
        const s = scope.ownerId
            ? { where: 'c.proxy_id IN (SELECT id FROM proxies WHERE owner_id = ? UNION SELECT proxy_id FROM proxy_shares WHERE user_id = ?)', params: [scope.ownerId, scope.ownerId] }
            : { where: '1 = 1', params: [] };
        if (proxyId) {
            s.where += ' AND c.proxy_id = ?';
            s.params = [...s.params, String(proxyId)];
        }
        const rows = db
            .prepare(
                `SELECT * FROM (
                     SELECT c.*, ROW_NUMBER() OVER (PARTITION BY c.proxy_id ORDER BY c.t DESC, c.id DESC) AS rn
                     FROM proxy_checks c WHERE ${s.where}
                 ) WHERE rn <= ${clampInt(perProxy, 1, CHECKS_PER_PROXY, CHECKS_PER_PROXY)} ORDER BY proxy_id, t, id`
            )
            .all(...s.params);
        const out = {};
        for (const r of rows) {
            const res = { t: r.t, ok: !!r.ok, source: r.source };
            if (r.ms !== null) res.ms = r.ms;
            if (r.ip) res.ip = r.ip;
            if (r.error) res.error = r.error;
            (out[r.proxy_id] ||= { results: [] }).results.push(res);
        }
        return out;
    }

    /**
     * One page of proxies for the panel, scored, filtered and sorted on the server, plus a
     * summary over ALL proxies in scope (not only the page).
     *   q       search in name, host, username, country, city, owner, exit IP
     *   filter  good | fair | poor | none | failing | stale
     *   sort    score (default) | speed | recent | name
     * -> { items: [proxy + { score, recent }], total, offset, nextOffset, summary }
     */
    function page(scope, { q = '', filter = '', sort = 'score', limit, offset, idsOnly = false } = {}) {
        const n = clampInt(limit, 1, 200, 50);
        const start = clampInt(offset, 0, 1e9, 0);
        const s = visibleSql(scope, 'x');
        const c = createdSql(scope, 'x');
        const rows = db.prepare(`${sel} WHERE ${s.where}${c.where} ORDER BY x.name COLLATE NOCASE, x.host, x.id`).all(...s.params, ...c.params);
        // Score from every kept check (it looks at the current exit IP only); bars show the latest 20.
        const checks = stats(scope);
        const now = clock.now();
        const all = rows.map((r) => {
            const results = (checks[r.id] && checks[r.id].results) || [];
            return { r, recent: results.slice(-SCORE_WINDOW), sc: scoreOf(results, now) };
        });

        const checked = all.filter((x) => x.sc.samples);
        const okSum = checked.reduce((a, x) => a + x.sc.okCount, 0);
        const sampleSum = checked.reduce((a, x) => a + x.sc.samples, 0);
        const speeds = checked.map((x) => x.sc.medianMs).filter((v) => v !== null).sort((a, b) => a - b);
        const bands = { good: 0, fair: 0, poor: 0, none: 0 };
        for (const x of all) bands[scoreBand(x.sc.value)]++;
        const summary = {
            total: all.length,
            disabled: all.filter((x) => !x.r.enabled).length,
            checked: checked.length,
            neverChecked: all.length - checked.length,
            ...bands,
            failing: checked.filter((x) => x.sc.lastOk === false).length,
            stale: checked.filter((x) => x.sc.stale).length,
            successRatio: sampleSum ? okSum / sampleSum : null,
            medianMs: speeds.length ? speeds[Math.floor(speeds.length / 2)] : null,
            lastChecked: checked.reduce((m, x) => Math.max(m, x.sc.lastChecked || 0), 0) || null
        };

        const term = str(q, 200).toLowerCase();
        let list = all.filter(({ r, sc }) => {
            if (term && ![r.name, r.host, r.username_template, r.country, r.city, r.owner_name, sc.lastIp].some((v) => String(v || '').toLowerCase().includes(term))) return false;
            if (!filter) return true;
            if (filter === 'disabled') return !r.enabled;
            if (filter === 'enabled') return !!r.enabled;
            if (filter === 'failing') return sc.lastOk === false;
            if (filter === 'stale') return sc.stale;
            return scoreBand(sc.value) === filter;
        });
        const byName = (a, b) => String(a.r.name).localeCompare(String(b.r.name), undefined, { numeric: true, sensitivity: 'base' }) || (a.r.id < b.r.id ? -1 : 1);
        const nullsLast = (x, y, fn) => (x === null) - (y === null) || (x === null ? 0 : fn(x, y));
        const sorters = {
            name: byName,
            speed: (a, b) => nullsLast(a.sc.medianMs, b.sc.medianMs, (x, y) => x - y) || byName(a, b),
            recent: (a, b) => nullsLast(a.sc.lastChecked, b.sc.lastChecked, (x, y) => y - x) || byName(a, b),
            score: (a, b) => nullsLast(a.sc.value, b.sc.value, (x, y) => y - x) || byName(a, b)
        };
        list = list.sort(sorters[sort] || sorters.score);
        // "Select all N" in the panel: every matching id, no rows.
        if (idsOnly) return { ids: list.map((x) => x.r.id), total: list.length };
        const slice = list.slice(start, start + n);
        const rep = ipReputation ? ipReputation.forIps(slice.map((x) => x.sc.lastIp)) : {};
        return {
            // `recent` feeds the small bars only: time, result, speed (full rows: GET /checks?proxyId=).
            items: slice.map(({ r, recent, sc }) => ({ ...shape(r), score: sc, ...(rep[sc.lastIp] ? { reputation: rep[sc.lastIp] } : {}), recent: recent.map((c) => (c.ms === undefined ? { t: c.t, ok: c.ok } : { t: c.t, ok: c.ok, ms: c.ms })) })),
            total: list.length,
            offset: start,
            nextOffset: start + slice.length < list.length ? start + slice.length : null,
            summary
        };
    }

    /** IP reputation (when switched on) of each proxy's latest exit IP in a stats() result: { ip: record }. */
    function ipInfoFor(statsById) {
        if (!ipReputation) return {};
        const ips = Object.values(statsById).map((x) => {
            const ok = x.results.filter((c) => c.ok && c.ip);
            return ok.length ? ok[ok.length - 1].ip : null;
        });
        return ipReputation.forIps(ips);
    }

    /** Rows the actor may change, by id (others are skipped, like unknown ids). */
    function touchable(actor, ids) {
        if (!Array.isArray(ids)) throw E.badRequest('ids must be an array');
        if (ids.length > MAX_BULK) throw E.badRequest(`At most ${MAX_BULK} proxies at once.`);
        const rows = [];
        for (const id of new Set(ids.map(String))) {
            const r = isId(id) ? db.prepare('SELECT * FROM proxies WHERE id = ?').get(id) : null;
            if (r && (r.owner_id === actor.id || actor.role === 'admin')) rows.push(r);
        }
        return rows;
    }

    /** Rows the actor may use (check): own, shared with them, or any for admins. */
    function usable(actor, ids) {
        if (!Array.isArray(ids)) throw E.badRequest('ids must be an array');
        if (ids.length > MAX_BULK) throw E.badRequest(`At most ${MAX_BULK} proxies at once.`);
        const rows = [];
        for (const id of new Set(ids.map(String))) {
            const r = isId(id) ? db.prepare('SELECT * FROM proxies WHERE id = ?').get(id) : null;
            if (canUse(actor, r)) rows.push(r);
        }
        return rows;
    }

    // ------------------------------------------------------------ sharing ----
    const validUserIds = (userIds) => {
        if (!Array.isArray(userIds)) throw E.badRequest('userIds must be an array');
        const ids = [...new Set(userIds.map(String))];
        for (const id of ids) if (!users.get(id)) throw E.validation({ userIds: 'Unknown user.' });
        return ids;
    };

    /** Replaces who a proxy is shared with (its owner is never listed). -> proxy */
    function setShares(actor, proxyId, userIds) {
        assertAdmin(actor);
        const row = get(proxyId);
        if (!row) throw E.notFound('Proxy not found.');
        const ids = validUserIds(userIds).filter((id) => id !== row.owner_id);
        const t = clock.now();
        db.transaction(() => {
            db.prepare('DELETE FROM proxy_shares WHERE proxy_id = ?').run(proxyId);
            const ins = db.prepare('INSERT OR IGNORE INTO proxy_shares (proxy_id, user_id, created_at, created_by) VALUES (?, ?, ?, ?)');
            for (const id of ids) ins.run(proxyId, id, t, actor.id);
        })();
        return shape(get(proxyId));
    }

    /** Shares (or stops sharing) many proxies with many users. -> { changed } */
    function shareMany(actor, proxyIds, userIds, action = 'share') {
        assertAdmin(actor);
        if (!['share', 'unshare'].includes(action)) throw E.validation({ action: 'Use share or unshare.' });
        if (!Array.isArray(proxyIds)) throw E.badRequest('ids must be an array');
        if (proxyIds.length > MAX_BULK) throw E.badRequest(`At most ${MAX_BULK} proxies at once.`);
        const uids = validUserIds(userIds);
        const t = clock.now();
        const ins = db.prepare('INSERT OR IGNORE INTO proxy_shares (proxy_id, user_id, created_at, created_by) VALUES (?, ?, ?, ?)');
        const del = db.prepare('DELETE FROM proxy_shares WHERE proxy_id = ? AND user_id = ?');
        let changed = 0;
        db.transaction(() => {
            for (const pid of new Set(proxyIds.map(String))) {
                const row = isId(pid) ? db.prepare('SELECT id, owner_id FROM proxies WHERE id = ?').get(pid) : null;
                if (!row) continue;
                for (const uid of uids) {
                    if (uid === row.owner_id) continue;
                    changed += action === 'share' ? ins.run(pid, uid, t, actor.id).changes : del.run(pid, uid).changes;
                }
            }
        })();
        return { changed };
    }

    /** Per user: proxies owned and shared with them (admin Users page). -> { [userId]: { own, shared } } */
    function countsByUser() {
        const out = {};
        for (const r of db.prepare('SELECT owner_id AS id, COUNT(*) AS n FROM proxies GROUP BY owner_id').all()) (out[r.id] ||= { own: 0, shared: 0 }).own = r.n;
        for (const r of db.prepare('SELECT user_id AS id, COUNT(*) AS n FROM proxy_shares GROUP BY user_id').all()) (out[r.id] ||= { own: 0, shared: 0 }).shared = r.n;
        return out;
    }

    /** Bulk on / off / delete -> { changed } */
    function bulkAction(actor, ids, action) {
        assertAdmin(actor);
        if (!['enable', 'disable', 'delete'].includes(action)) throw E.validation({ action: 'Use enable, disable or delete.' });
        const rows = touchable(actor, ids);
        const t = clock.now();
        const upd = db.prepare('UPDATE proxies SET enabled = ?, updated_at = ?, updated_by = ? WHERE id = ?');
        const del = db.prepare('DELETE FROM proxies WHERE id = ?');
        let changed = 0;
        db.transaction(() => {
            for (const r of rows) changed += action === 'delete' ? del.run(r.id).changes : upd.run(action === 'enable' ? 1 : 0, t, actor.id, r.id).changes;
        })();
        return { changed };
    }

    /**
     * Checks proxies from the server (8 at a time) and stores the results as checks with
     * source "server". -> [{ id, name, ok, ms, ip, error }]
     */
    async function serverCheck(actor, ids, { concurrency = 8 } = {}) {
        const rows = usable(actor, ids);
        if (rows.length > 100) throw E.badRequest('At most 100 proxies per check.');
        const results = new Array(rows.length);
        let next = 0;
        const worker = async () => {
            while (next < rows.length) {
                const i = next++;
                const r = rows[i];
                let res;
                try {
                    const lo = Math.min(r.session_start, r.session_end), hi = Math.max(r.session_start, r.session_end);
                    const session = lo + Math.floor(Math.random() * (hi - lo + 1));
                    const username = r.username_template ? renderUsername(r.username_template, { session, country: r.country, city: r.city }) : '';
                    res = await checkProxy({ scheme: r.scheme, host: r.host, port: r.port, username, password: cipher.decrypt(r.password_enc) ?? '' });
                } catch (err) {
                    res = { ok: false, error: String((err && err.message) || err) };
                }
                results[i] = { id: r.id, name: r.name, t: clock.now(), ...res };
            }
        };
        await Promise.all(Array.from({ length: Math.min(concurrency, rows.length) }, worker));
        addChecks(actor, results.map((x) => ({ proxyId: x.id, t: x.t, ok: x.ok, ms: x.ms, ip: x.ip, error: x.error })), { fromServer: true });
        return results;
    }

    /**
     * A browser got 407 from this proxy even after asking for the login again. The server
     * checks the same proxy with the same username: if it works here, the login is right and
     * the browser's failure was a browser problem (Chrome's saved proxy login), so the
     * extension doesn't count it. The username must fit the proxy's template (only the
     * session number may vary), so this can't be used to try other logins.
     * -> { ok, ms?, ip?, error?, username, t, cached }
     */
    const recheckCache = new Map();
    const RECHECK_EVERY_MS = 60_000;
    const escapeRx = (t) => String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    function usernameFits(r, username) {
        const tpl = r.username_template || '';
        let rx = '';
        let last = 0;
        const sessions = [];
        for (const m of tpl.matchAll(/\{([a-z]+)\}/g)) {
            rx += escapeRx(tpl.slice(last, m.index));
            if (m[1] === 'session') {
                rx += '(\\d{1,9})';
                sessions.push(true);
            } else if (m[1] === 'country' || m[1] === 'city') {
                rx += escapeRx(String(r[m[1]] || '').trim());
            } else {
                return false;
            }
            last = m.index + m[0].length;
        }
        rx += escapeRx(tpl.slice(last));
        const found = new RegExp(`^${rx}$`).exec(username);
        if (!found) return false;
        const lo = Math.min(r.session_start, r.session_end), hi = Math.max(r.session_start, r.session_end);
        return found.slice(1).every((n) => Number(n) >= lo && Number(n) <= hi);
    }

    async function recheck(actor, id, { username } = {}) {
        const r = usable(actor, [id])[0];
        if (!r) throw E.notFound('Proxy not found.');
        let user;
        if (username !== undefined && username !== null && username !== '') {
            user = str(username, 300);
            if (!usernameFits(r, user)) throw E.validation({ username: "This username doesn't belong to this proxy." });
        } else {
            try {
                user = r.username_template ? renderUsername(r.username_template, { session: Math.min(r.session_start, r.session_end), country: r.country, city: r.city }) : '';
            } catch (err) {
                throw E.validation({ username: String(err.message || err) });
            }
        }
        const key = `${actor.id}|${r.id}|${user}`;
        const now = clock.now();
        for (const [k, v] of recheckCache) if (now - v.t > RECHECK_EVERY_MS) recheckCache.delete(k);
        const hit = recheckCache.get(key);
        if (hit) return { ...hit, cached: true };

        const password = cipher.decrypt(r.password_enc) ?? '';
        const pw = `password ${password.length} chars #${passwordTag(password)}`;
        let res;
        try {
            res = await checkProxy({ scheme: r.scheme, host: r.host, port: r.port, username: user, password });
        } catch (err) {
            res = { ok: false, error: String((err && err.message) || err) };
        }
        const out = { ok: !!res.ok, ms: res.ms, ip: res.ip, error: res.error, username: user, t: clock.now() };
        recheckCache.set(key, out);
        addChecks(actor, [{ proxyId: r.id, t: out.t, ok: out.ok, ms: out.ms, ip: out.ip, error: out.error }], { fromServer: true });
        addLogs(actor, [
            {
                level: out.ok ? 'info' : 'warn',
                event: 'browser_407_recheck',
                profile: r.name,
                profileId: r.id,
                detail: out.ok
                    ? `browser got 407 as ${user}; the server's check with the same login (${pw}) worked (${out.ip}, ${out.ms} ms), so the browser failure is not counted`
                    : `browser got 407 as ${user}; the server's check (${pw}) failed too: ${out.error}`
            }
        ]);
        return { ...out, cached: false };
    }

    // --------------------------------------------------------------- logs ----
    function addLogs(actor, items) {
        if (!Array.isArray(items)) throw E.badRequest('items must be an array');
        if (items.length > MAX_POST) throw E.badRequest(`At most ${MAX_POST} items per request.`);
        const ins = db.prepare('INSERT OR IGNORE INTO rs_logs (id, owner_id, client_id, t, level, event, profile, profile_id, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        const now = clock.now();
        let saved = 0;
        db.transaction(() => {
            for (const it of items) {
                if (!it || typeof it !== 'object') continue;
                const event = str(it.event, 200);
                if (!event) continue;
                const t = Number(it.t);
                saved += ins.run(
                    newId(),
                    actor.id,
                    str(it.id, 100) || null,
                    Number.isFinite(t) && t > 0 ? Math.floor(t) : now,
                    ['info', 'warn', 'error'].includes(it.level) ? it.level : 'info',
                    event,
                    str(it.profile, 200) || null,
                    str(it.profileId, 100) || null,
                    str(it.detail, 2000) || null,
                    now
                ).changes;
            }
        })();
        return saved;
    }

    function listLogs(scope, { limit } = {}) {
        const n = clampInt(limit, 1, 5000, 2000);
        const s = scopeSql(scope, 'l');
        const rows = db
            .prepare(`SELECT l.*, u.username AS owner_name FROM rs_logs l JOIN users u ON u.id = l.owner_id WHERE ${s.where} ORDER BY l.t DESC, l.id DESC LIMIT ?`)
            .all(...s.params, n);
        return rows.reverse().map((r) => {
            const o = { t: r.t, level: r.level, event: r.event };
            if (r.profile) o.profile = r.profile;
            if (r.profile_id) o.profileId = r.profile_id;
            if (r.detail) o.detail = r.detail;
            o.ownerId = r.owner_id;
            o.ownerName = r.owner_name;
            return o;
        });
    }

    function clearLogs(actor) {
        return db.prepare('DELETE FROM rs_logs WHERE owner_id = ?').run(actor.id).changes;
    }


    /** Score of each given proxy, worked out here so the extension never scores check
     * history itself: { [id]: { v: 0..100 | null, s?: true when the latest check is old } }. */
    function scoresFor(scope, ids) {
        const checks = stats(scope);
        const now = clock.now();
        const out = {};
        for (const id of ids) {
            const sc = scoreOf((checks[id] && checks[id].results) || [], now);
            out[id] = sc.stale ? { v: sc.value, s: true } : { v: sc.value };
        }
        return out;
    }
    return { setShares, scoresFor, shareMany, countsByUser, list, page, get, create, bulkCreate, previewBulk, update, remove, count, addChecks, stats, ipInfoFor, bulkAction, serverCheck, recheck, addLogs, listLogs, clearLogs };
}

module.exports = { createProxies, normalizeProxy, SCHEMES };
