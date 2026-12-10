'use strict';
/**
 * Webshare usage statistics. Read-only: tokens are only used to read usage and the
 * list of sub-users, never to change anything in Webshare.
 *
 *   org key      the admin's Webshare API key (owner 'org'): reads the whole account and,
 *                with X-Subuser, the sub-users linked to OrbitHub users.
 *   own token    a user's own Webshare API key (owner = user id): reads their own account.
 *
 * Usage for a user comes from (1) their own token, else (2) their linked sub-user through
 * the org key, else (3) for admins, the whole account through the org key.
 * Tokens are stored encrypted and never returned (only the last 4 characters).
 */
const { E } = require('../lib/errors');
const { str } = require('../lib/util');

const ORG = 'org';
const DAY = 24 * 3600 * 1000;
const GB = 1024 ** 3;

function createWebshare({ db, clock, cipher, users, audit, client, cacheMs = 10 * 60 * 1000 }) {
    const cache = new Map();
    const tokenRow = (owner) => db.prepare('SELECT * FROM webshare_tokens WHERE owner = ?').get(owner) || null;
    const tokenOf = (owner) => {
        const r = tokenRow(owner);
        return r ? cipher.decrypt(r.token_enc) : null;
    };
    const status = (owner) => {
        const r = tokenRow(owner);
        return r ? { connected: true, last4: r.last4, email: r.email || null, updatedAt: r.updated_at } : { connected: false };
    };
    const assertAdmin = (actor) => {
        if (!actor || actor.role !== 'admin') throw E.forbidden('Only an admin can do this.');
    };
    const clearCache = () => cache.clear();

    async function cached(key, fn) {
        const hit = cache.get(key);
        if (hit && clock.now() - hit.t < cacheMs) return hit.v;
        const v = await fn();
        cache.set(key, { t: clock.now(), v });
        return v;
    }

    /** Checks the key with Webshare (profile), then stores it encrypted. */
    async function saveToken(owner, raw, actor) {
        const token = str(raw, 300);
        if (!token || /\s/.test(token) || token.length < 16) throw E.validation({ token: 'Paste the API key from Webshare (Dashboard → API keys).' });
        const profile = await client.profile(token);
        const t = clock.now();
        db.prepare(
            `INSERT INTO webshare_tokens (owner, token_enc, last4, email, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(owner) DO UPDATE SET token_enc = excluded.token_enc, last4 = excluded.last4, email = excluded.email, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
        ).run(owner, cipher.encrypt(token), token.slice(-4), str(profile && profile.email, 200) || null, t, t, actor ? actor.id : null);
        audit.record({ actor, action: owner === ORG ? 'webshare.key.set' : 'webshare.token.set', target: owner });
        clearCache();
        return status(owner);
    }

    function removeToken(owner, actor) {
        db.prepare('DELETE FROM webshare_tokens WHERE owner = ?').run(owner);
        audit.record({ actor, action: owner === ORG ? 'webshare.key.remove' : 'webshare.token.remove', target: owner });
        clearCache();
        return status(owner);
    }

    // ---- admin key + sub-users ----
    const orgStatus = (actor) => (assertAdmin(actor), status(ORG));
    const setOrgKey = async (actor, token) => (assertAdmin(actor), saveToken(ORG, token, actor));
    const removeOrgKey = (actor) => (assertAdmin(actor), removeToken(ORG, actor));

    async function subusers(actor) {
        assertAdmin(actor);
        const token = tokenOf(ORG);
        if (!token) throw E.validation({ token: 'Connect your Webshare API key in Settings first.' });
        const list = await cached('subusers', () => client.subusers(token));
        return list.map((s) => ({
            id: String(s.id),
            label: s.label || `Sub-user ${s.id}`,
            limitGb: typeof s.proxy_limit === 'number' ? s.proxy_limit : null,
            maxThreads: s.max_thread_count ?? null,
            bandwidthBytes: (s.aggregate_stats && s.aggregate_stats.bandwidth_total) || 0
        }));
    }

    /** Links a user to a sub-user of the admin's account (null unlinks). -> link */
    async function linkSubuser(actor, userId, subuserId) {
        assertAdmin(actor);
        if (!users.get(userId)) throw E.notFound('User not found.');
        let label = null;
        if (subuserId !== null && subuserId !== undefined && subuserId !== '') {
            const s = (await subusers(actor)).find((x) => x.id === String(subuserId));
            if (!s) throw E.validation({ subuserId: 'This sub-user is not in your Webshare account.' });
            label = s.label;
            subuserId = s.id;
        } else subuserId = null;
        db.prepare('UPDATE users SET webshare_subuser_id = ?, webshare_subuser_label = ? WHERE id = ?').run(subuserId, label, userId);
        audit.record({ actor, action: 'webshare.subuser.link', target: userId, detail: { subuserId, label } });
        clearCache();
        return subuserId ? { id: subuserId, label } : null;
    }

    /** What is connected for a user (no secrets). */
    function linkOf(userId) {
        const u = users.get(userId);
        if (!u) throw E.notFound('User not found.');
        return {
            own: status(userId),
            subuser: u.webshare_subuser_id ? { id: u.webshare_subuser_id, label: u.webshare_subuser_label || `Sub-user ${u.webshare_subuser_id}` } : null,
            orgConnected: !!tokenRow(ORG),
            isAdmin: u.role === 'admin'
        };
    }

    // ---- usage ----
    /** Where a user's usage comes from, or null. */
    function sourceFor(user) {
        const own = tokenOf(user.id);
        if (own) return { kind: 'own', token: own, subuser: null, label: (tokenRow(user.id) || {}).email || 'Your Webshare account' };
        const org = tokenOf(ORG);
        if (org && user.webshare_subuser_id) return { kind: 'subuser', token: org, subuser: user.webshare_subuser_id, label: user.webshare_subuser_label || `Sub-user ${user.webshare_subuser_id}` };
        if (org && user.role === 'admin') return { kind: 'account', token: org, subuser: null, label: (tokenRow(ORG) || {}).email || 'Webshare account' };
        return null;
    }

    /**
     * Usage for the last `days` days (1–90). A user may read their own; admins anyone's.
     * -> { connected:false, reason } or { connected:true, source, label, from, to, bandwidthBytes, limitBytes,
     *      requests, successful, failed, errorReasons[], lastRequestAt, daily[{ day, bytes, requests, failed }] }
     */
    async function usage(actor, userId, { days = 30 } = {}) {
        const targetId = userId || actor.id;
        if (targetId !== actor.id && actor.role !== 'admin') throw E.forbidden('You can only see your own usage.');
        const user = users.get(targetId);
        if (!user) throw E.notFound('User not found.');
        const src = sourceFor(user);
        if (!src) {
            return {
                connected: false,
                reason: actor.role === 'admin' && targetId !== actor.id
                    ? 'Link this user to a Webshare sub-user, or the user can connect their own Webshare API key.'
                    : 'Connect your Webshare API key in My account to see your usage.'
            };
        }
        const n = Math.min(89, Math.max(1, Math.floor(Number(days)) || 30));
        const to = clock.now();
        const from = to - n * DAY;
        const iso = (t) => new Date(t).toISOString();
        const key = `${src.kind}:${targetId}:${src.subuser || ''}:${n}`;
        const data = await cached(key, async () => {
            const [agg, hourly, limitGb] = await Promise.all([
                client.aggregate(src.token, { gte: iso(from), lte: iso(to), subuser: src.subuser }),
                client.stats(src.token, { gte: iso(from), lte: iso(to), subuser: src.subuser }),
                limitFor(src)
            ]);
            return { agg: agg || {}, hourly: Array.isArray(hourly) ? hourly : (hourly && hourly.results) || [], limitGb };
        });
        const byDay = new Map();
        for (let t = from; t <= to + 1; t += DAY) byDay.set(iso(t).slice(0, 10), { day: iso(t).slice(0, 10), bytes: 0, requests: 0, failed: 0 });
        for (const h of data.hourly) {
            if (!h || h.is_projected) continue;
            const d = byDay.get(iso(Date.parse(h.timestamp)).slice(0, 10));
            if (!d) continue;
            d.bytes += Number(h.bandwidth_total) || 0;
            d.requests += Number(h.requests_total) || 0;
            d.failed += Number(h.requests_failed) || 0;
        }
        const a = data.agg;
        return {
            connected: true,
            source: src.kind,
            label: src.label,
            days: n,
            from,
            to,
            bandwidthBytes: Number(a.bandwidth_total) || 0,
            limitBytes: data.limitGb ? Math.round(data.limitGb * GB) : null,
            requests: Number(a.requests_total) || 0,
            successful: Number(a.requests_successful) || 0,
            failed: Number(a.requests_failed) || 0,
            errorReasons: (a.error_reasons || [])
                .map((e) => ({ reason: e.reason, howToFix: e.how_to_fix || '', httpStatus: e.http_status ?? null, count: Number(e.count) || 0 }))
                .sort((x, y) => y.count - x.count)
                .slice(0, 5),
            lastRequestAt: a.last_request_sent_at ? Date.parse(a.last_request_sent_at) || null : null,
            daily: [...byDay.values()]
        };
    }

    /** Bandwidth limit in GB (null = unlimited / unknown): the sub-user's, or the active plan's. */
    async function limitFor(src) {
        try {
            if (src.kind === 'subuser') {
                const list = await cached('subusers', () => client.subusers(src.token));
                const s = list.find((x) => String(x.id) === String(src.subuser));
                return s && s.proxy_limit > 0 ? s.proxy_limit : null;
            }
            const plans = await client.plans(src.token);
            const p = plans.find((x) => x.status === 'active') || plans[0];
            return p && p.bandwidth_limit > 0 ? p.bandwidth_limit : null;
        } catch (_) {
            return null; // the limit is a nice-to-have; usage still shows
        }
    }

    return {
        orgStatus, setOrgKey, removeOrgKey, subusers, linkSubuser, linkOf, usage,
        myStatus: (actor) => linkOf(actor.id),
        setMyToken: (actor, token) => saveToken(actor.id, token, actor),
        removeMyToken: (actor) => removeToken(actor.id, actor),
        ORG
    };
}

module.exports = { createWebshare };
