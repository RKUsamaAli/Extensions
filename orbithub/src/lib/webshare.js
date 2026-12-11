'use strict';
/**
 * Minimal Webshare API client (https://apidocs.webshare.io) – read-only calls for usage:
 * profile (check a key), plans (bandwidth limit), sub-users, stats and aggregate stats.
 * Auth header: "Authorization: Token <key>"; a sub-user's data: "X-Subuser: <id>".
 * `fetchImpl` and `base` are injectable for tests.
 */
const { HttpError, E } = require('./errors');

const DEFAULT_BASE = 'https://proxy.webshare.io';

function createWebshareClient({ fetchImpl = globalThis.fetch, base = DEFAULT_BASE, timeoutMs = 15000 } = {}) {
    const root = String(base).replace(/\/+$/, '');

    async function request(token, path, { query, subuser } = {}) {
        const url = new URL(root + path);
        for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
        const headers = { Authorization: `Token ${token}`, Accept: 'application/json' };
        if (subuser) headers['X-Subuser'] = String(subuser);
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        let res;
        try {
            res = await fetchImpl(url.toString(), { headers, signal: ctrl.signal });
        } catch (err) {
            throw new HttpError(502, 'webshare_unreachable', ctrl.signal.aborted ? 'Webshare did not answer in time.' : "Can't reach Webshare from this server.");
        } finally {
            clearTimeout(timer);
        }
        if (res.status === 401) throw E.validation({ token: 'Webshare did not accept this API key.' }, 'Webshare did not accept this API key.');
        if (res.status === 403) throw new HttpError(502, 'webshare_forbidden', 'Webshare refused this request (for sub-users, accept the sub-user terms in Webshare first).');
        if (res.status === 429) throw new HttpError(503, 'webshare_rate_limited', 'Webshare is rate-limiting us; try again in a minute.');
        if (!res.ok) throw new HttpError(502, 'webshare_error', `Webshare answered HTTP ${res.status}.`);
        return res.json();
    }

    /** Follows count/next/results pages (max 20 pages). */
    async function all(token, path, opts = {}) {
        const out = [];
        for (let page = 1; page <= (opts.maxPages || 20); page++) {
            const r = await request(token, path, { ...opts, query: { ...(opts.query || {}), page, page_size: 100 } });
            out.push(...((r && r.results) || []));
            if (!r || !r.next) break;
        }
        return out;
    }

    return {
        profile: (token) => request(token, '/api/v2/profile/'),
        plans: (token) => all(token, '/api/v2/subscription/plan/'),
        /** The current subscription: start_date / end_date = the billing cycle (30 days). */
        subscription: async (token) => {
            const r = await request(token, '/api/v2/subscription/');
            return r && Array.isArray(r.results) ? r.results[0] || null : r;
        },
        subusers: (token) => all(token, '/api/v2/subuser/'),
        /** One summary object for the period. */
        aggregate: (token, { gte, lte, subuser } = {}) => request(token, '/api/v2/stats/aggregate/', { subuser, query: { timestamp__gte: gte, timestamp__lte: lte } }),
        /** Failed requests (newest first) for the period; at most `pages` pages of 100. */
        failedActivity: (token, { gte, lte, subuser, pages = 10 } = {}) =>
            all(token, '/api/v2/proxy/activity/', { subuser, maxPages: pages, query: { error_reason: '*', timestamp__gte: gte, timestamp__lte: lte } }),
        /** Hourly stat objects (bare array; hours without use are left out). */
        stats: (token, { gte, lte, subuser } = {}) => request(token, '/api/v2/stats/', { subuser, query: { timestamp__gte: gte, timestamp__lte: lte } })
    };
}

module.exports = { createWebshareClient, DEFAULT_BASE };
