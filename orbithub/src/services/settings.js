'use strict';
/**
 * Admin settings, stored as JSON per key, with defaults:
 *   allowSignup       users may register themselves (they wait for approval)
 *   minVersion        oldest extension version allowed to sign in / call the API
 *   enabled           kill switch per extension
 *   logRetentionDays  logs, sightings and checks older than this are deleted
 *   proxyBypass       sites ProxyDeck never sends through the proxy ("example.com" = it and its subdomains)
 *   proxyMode         "all": everything goes through the proxy except proxyBypass;
 *                     "only": only the sites in proxyOnly go through it, the rest connects directly
 *   proxyOnly         sites that use the proxy when proxyMode is "only" (same format as proxyBypass)
 *   iosMinVersion     oldest ProxyDeck iPhone app allowed (it reports versions as "1.0.0+ios")
 *   ipReputation      look up proxy exit IPs at proxycheck.io (risk score, proxy / VPN / hosting flags)
 *   loginTrace        the extension logs every proxy login challenge and 407 ("trace" lines); for debugging
 */
const { EXTS, isExt } = require('../lib/util');
const { E } = require('../lib/errors');

const DEFAULTS = Object.freeze({
    allowSignup: false,
    minVersion: { citamate: '0.0.0', proxydeck: '0.0.0' },
    enabled: { citamate: true, proxydeck: true },
    logRetentionDays: 90,
    proxyBypass: [],
    ipReputation: false,
    loginTrace: false,
    proxyMode: 'all',
    iosMinVersion: '0.0.0',
    proxyOnly: []
});

const HOST_RE = /^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z0-9-]{2,63}$/;
/** "https://Www.Example.com/x" / "*.example.com" -> "www.example.com" / "example.com" (null if not a host name). */
function cleanHost(v) {
    let h = String(v || '').trim().toLowerCase();
    h = h.replace(/^[a-z]+:\/\//, '').replace(/[/:?#].*$/, '').replace(/^\*\./, '').replace(/^\.+|\.+$/g, '');
    return HOST_RE.test(h) ? h : null;
}

const VERSION_RE = /^\d+(\.\d+){0,3}$/;

function createSettings({ db, clock }) {
    const getRow = db.prepare('SELECT value_json FROM settings WHERE key = ?');
    const upsert = db.prepare(
        'INSERT INTO settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by'
    );

    function getAll() {
        const out = JSON.parse(JSON.stringify(DEFAULTS));
        for (const key of Object.keys(DEFAULTS)) {
            const row = getRow.get(key);
            if (!row) continue;
            const v = JSON.parse(row.value_json);
            out[key] = typeof DEFAULTS[key] === 'object' && DEFAULTS[key] !== null && !Array.isArray(DEFAULTS[key]) ? { ...DEFAULTS[key], ...v } : v;
        }
        return out;
    }

    /** Validates and stores a partial update. -> all values */
    function update(patch, actor) {
        if (!patch || typeof patch !== 'object') throw E.badRequest('values must be an object');
        const fields = {};
        const next = {};
        if ('allowSignup' in patch) next.allowSignup = !!patch.allowSignup;
        if ('ipReputation' in patch) next.ipReputation = !!patch.ipReputation;
        if ('loginTrace' in patch) next.loginTrace = !!patch.loginTrace;
        if ('logRetentionDays' in patch) {
            const n = Number(patch.logRetentionDays);
            if (!Number.isInteger(n) || n < 1 || n > 3650) fields.logRetentionDays = 'Enter a number of days (1–3650).';
            else next.logRetentionDays = n;
        }
        for (const key of ['proxyBypass', 'proxyOnly']) {
            if (!(key in patch)) continue;
            const list = Array.isArray(patch[key]) ? patch[key] : String(patch[key] || '').split(/[\s,]+/);
            const out = [];
            const bad = [];
            for (const v of list) {
                if (!String(v).trim()) continue;
                const h = cleanHost(v);
                if (!h) bad.push(String(v).slice(0, 60));
                else if (!out.includes(h)) out.push(h);
            }
            if (bad.length) fields[key] = `Not a site name: ${bad.slice(0, 3).join(', ')}`;
            else if (out.length > 300) fields[key] = 'At most 300 sites.';
            else next[key] = out.sort();
        }
        if ('iosMinVersion' in patch) {
            const iv = patch.iosMinVersion === null || patch.iosMinVersion === '' ? '0.0.0' : String(patch.iosMinVersion);
            if (!VERSION_RE.test(iv)) fields.iosMinVersion = 'Use a version like 1.0.0.';
            else next.iosMinVersion = iv;
        }
        if ('proxyMode' in patch) {
            if (patch.proxyMode !== 'all' && patch.proxyMode !== 'only') fields.proxyMode = 'Choose "all" or "only".';
            else next.proxyMode = patch.proxyMode;
        }
        // "Only these sites" with no sites would send nothing through the proxy.
        const mode = next.proxyMode || getAll().proxyMode;
        const only = next.proxyOnly || getAll().proxyOnly;
        if (mode === 'only' && !only.length && !fields.proxyOnly) fields.proxyOnly = 'Add at least one site, or send everything through the proxy.';
        for (const key of ['minVersion', 'enabled']) {
            if (!(key in patch)) continue;
            const v = patch[key];
            if (!v || typeof v !== 'object') {
                fields[key] = 'Must be an object per extension.';
                continue;
            }
            const cur = getAll()[key];
            for (const [ext, val] of Object.entries(v)) {
                if (!isExt(ext)) {
                    fields[`${key}.${ext}`] = 'Unknown extension.';
                } else if (key === 'minVersion') {
                    if (!VERSION_RE.test(String(val))) fields[`${key}.${ext}`] = 'Use a version like 1.6.0.';
                    else cur[ext] = String(val);
                } else {
                    cur[ext] = !!val;
                }
            }
            next[key] = cur;
        }
        if (Object.keys(fields).length) throw E.validation(fields);
        const t = clock.now();
        db.transaction(() => {
            for (const [k, v] of Object.entries(next)) upsert.run(k, JSON.stringify(v), t, actor ? actor.id : null);
        })();
        return getAll();
    }

    return { getAll, update, DEFAULTS, EXTS };
}

module.exports = { createSettings, DEFAULTS, cleanHost };
