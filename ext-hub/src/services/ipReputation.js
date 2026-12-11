'use strict';
/**
 * Optional IP reputation of proxy exit IPs, from proxycheck.io (API v3: GET /v3/<ip>?key=...).
 * Off unless an admin switches it on (Settings). Each lookup sends the exit IP to proxycheck.io.
 * Results are cached per IP for 24 h, so a busy panel costs a few lookups a day: the free plan
 * allows 100 a day without a key, 1,000 with a free key (PROXYCHECK_KEY).
 *
 * Lookups run in the background: forIps() answers from the cache at once and queues what is
 * missing, so the next page load shows it.
 *
 * Stored per IP: { risk 0..100 | null, flags: [proxy|vpn|tor|compromised|scraper|hosting|anonymous],
 *                  type: Residential|Business|Wireless|Hosting|null, provider, checkedAt }
 */
const CACHE_MS = 24 * 3600 * 1000;
const MAX_QUEUE = 200;
const FLAG_KEYS = ['proxy', 'vpn', 'tor', 'compromised', 'scraper', 'hosting', 'anonymous'];
const IP_RE = /^(\d{1,3}(\.\d{1,3}){3}|[0-9a-f:]{2,39})$/i;

const yes = (v) => v === true || v === 'yes' || v === 1;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : typeof v === 'string' && /^\d+$/.test(v) ? Math.min(100, Number(v)) : null);

/** One proxycheck.io answer (v3, and v2 for safety) -> our compact record, or null if it has no entry for the IP. */
function parseAnswer(json, ip) {
    const e = json && json[ip];
    if (!e || typeof e !== 'object') return null;
    const det = e.detections && typeof e.detections === 'object' ? e.detections : {};
    const flags = FLAG_KEYS.filter((k) => yes(det[k]) || yes(e[k]));
    // v2: "proxy": "yes" + "type": "VPN" / "SOCKS5" / "Hosting"...
    if (yes(e.proxy) && typeof e.type === 'string' && /vpn/i.test(e.type) && !flags.includes('vpn')) flags.push('vpn');
    const net = e.network && typeof e.network === 'object' ? e.network : {};
    const type = net.type || (typeof e.type === 'string' && !yes(e.proxy) ? e.type : null) || null;
    if (/hosting/i.test(String(type || '')) && !flags.includes('hosting')) flags.push('hosting');
    return {
        risk: num(det.risk ?? e.risk ?? det.risk_score ?? e.risk_score),
        flags,
        type: type ? String(type).slice(0, 40) : null,
        provider: String(net.provider || net.organisation || e.provider || e.organisation || '').slice(0, 120) || null
    };
}

function createIpReputation({ db, clock, settings, config = {}, fetchImpl = globalThis.fetch, log = () => {} }) {
    const base = String(config.proxycheckApiBase || 'https://proxycheck.io').replace(/\/+$/, '');
    const key = config.proxycheckKey || '';
    const getRow = db.prepare('SELECT data_json, t FROM ip_reputation WHERE ip = ?');
    const put = db.prepare('INSERT INTO ip_reputation (ip, data_json, t) VALUES (?, ?, ?) ON CONFLICT(ip) DO UPDATE SET data_json = excluded.data_json, t = excluded.t');
    const queue = new Set();
    let running = null;
    /** After a refusal (daily limit, bad key) wait an hour before asking again. */
    let pausedUntil = 0;

    const enabled = () => !!settings.getAll().ipReputation;

    function cached(ip) {
        const row = getRow.get(ip);
        if (!row) return null;
        return { ...JSON.parse(row.data_json), checkedAt: row.t, fresh: clock.now() - row.t < CACHE_MS };
    }

    async function lookup(ip) {
        const url = `${base}/v3/${encodeURIComponent(ip)}${key ? `?key=${encodeURIComponent(key)}` : ''}`;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 10000);
        try {
            const res = await fetchImpl(url, { headers: { Accept: 'application/json' }, signal: ctrl.signal });
            const json = await res.json().catch(() => null);
            if (!res.ok || !json || json.status === 'denied' || json.status === 'error') {
                pausedUntil = clock.now() + 3600 * 1000;
                log('ip reputation lookup refused', { status: res.status, message: json && json.message });
                return null;
            }
            return parseAnswer(json, ip);
        } finally {
            clearTimeout(timer);
        }
    }

    async function drain() {
        while (queue.size && enabled() && clock.now() >= pausedUntil) {
            const ip = queue.values().next().value;
            queue.delete(ip);
            const c = cached(ip);
            if (c && c.fresh) continue;
            try {
                const rec = await lookup(ip);
                if (rec) put.run(ip, JSON.stringify(rec), clock.now());
            } catch (err) {
                log('ip reputation lookup failed', { error: err && err.message });
                pausedUntil = clock.now() + 10 * 60 * 1000;
            }
        }
        queue.clear();
        running = null;
    }

    /** Cached records for these IPs ({ ip: record }); missing or old ones are looked up in the background. */
    function forIps(ips) {
        if (!enabled()) return {};
        const out = {};
        for (const ip of new Set(ips.filter((x) => typeof x === 'string' && IP_RE.test(x)))) {
            const c = cached(ip);
            if (c) out[ip] = { risk: c.risk, flags: c.flags, type: c.type, provider: c.provider, checkedAt: c.checkedAt };
            if ((!c || !c.fresh) && queue.size < MAX_QUEUE) queue.add(ip);
        }
        if (queue.size && !running) running = drain();
        return out;
    }

    /** For tests: wait for the background lookups. */
    const idle = () => running || Promise.resolve();

    /** Drops records older than a week. */
    const sweep = () => db.prepare('DELETE FROM ip_reputation WHERE t < ?').run(clock.now() - 7 * CACHE_MS).changes;

    return { forIps, idle, sweep, enabled };
}

module.exports = { createIpReputation, parseAnswer };
