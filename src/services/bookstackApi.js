'use strict';
/**
 * BookStack upstream client — REST /api with one operator API token (Authorization: Token id:secret).
 *
 * ENV (operator only — never taken from a tool call):
 *   BOOKSTACK_URL            base URL of BookStack, e.g. http://127.0.0.1:6875 (BOOKSTACK_BASE_URL accepted for 1.x configs)
 *   BOOKSTACK_TOKEN_ID       API token id of a dedicated service user (Edit Profile → API Tokens)
 *   BOOKSTACK_TOKEN_SECRET   its secret
 *   BOOKSTACK_PUBLIC_URL     optional: the URL people open in a browser (default BOOKSTACK_URL) — web links only
 *
 * Path safety (2.0.0 — 1.x put ids and the export format into the path unchecked): an upstream path is ALWAYS built from a list of
 * segments by path(): an id is a positive integer, a kind / format is from a list, everything else is a constant of ours. Query values
 * come only from per-tool allow-lists / validators. The final URL is re-parsed and refused unless its path is byte-identical to the one
 * built and under <base>/api/. GET only; redirects are never followed; no agent-supplied URL is ever fetched (a link attachment's
 * address is returned as data, never opened).
 */
const fetch = require('node-fetch');

const TIMEOUT_MS = 20000;
const MAX_JSON_BYTES = 16 * 1024 * 1024;

function fail(message, code, statusCode) { return Object.assign(new Error(message), { code, statusCode }); }
const bad = (m) => fail(m, 'validation_error', 422);

const POS_RE = /^[1-9][0-9]{0,17}$/;
const v = {
  int(val, k) { const s = typeof val === 'number' ? String(val) : val; if (typeof s !== 'string' || !POS_RE.test(s)) throw bad(`${k} must be a positive integer`); return s; },
  enumOf(val, k, list) { if (!list.includes(val)) throw bad(`${k} must be one of: ${list.join(', ')}`); return val; },
};

/** Build an upstream API path (below /api) from typed segments. Strings are our constants; { one } is one validated value. */
function path(...parts) {
  const out = [];
  for (const p of parts) {
    if (typeof p === 'string') { out.push(p); continue; }
    if (p && p.one !== undefined) { out.push(encodeURIComponent(String(p.one))); continue; }
    throw fail('invalid path part', 'internal_error', 500);
  }
  return '/' + out.join('/');
}

function config(env = process.env) {
  const base = String(env.BOOKSTACK_URL || env.BOOKSTACK_BASE_URL || '').replace(/\/+$/, '');
  return { base, publicBase: String(env.BOOKSTACK_PUBLIC_URL || base).replace(/\/+$/, ''), id: env.BOOKSTACK_TOKEN_ID || '', secret: env.BOOKSTACK_TOKEN_SECRET || '' };
}

/** query: { key: value } — keys are ours (allow-listed per tool), values are validated strings / numbers. */
function qs(params) {
  const q = new URLSearchParams();
  for (const [k, val] of Object.entries(params || {})) {
    if (val === undefined || val === null || val === '') continue;
    q.set(k, String(val));
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

function createClient(env = process.env) {
  function target(apiPath, query) {
    const c = config(env);
    if (!c.base) throw fail('BOOKSTACK_URL is not configured', 'config_error', 500);
    if (!c.id || !c.secret) throw fail('BOOKSTACK_TOKEN_ID / BOOKSTACK_TOKEN_SECRET are not configured', 'config_error', 500);
    if (typeof apiPath !== 'string' || !apiPath.startsWith('/') || apiPath.startsWith('//')) throw fail('invalid upstream path', 'internal_error', 500);
    const baseUrl = new URL(c.base);
    const expected = baseUrl.pathname.replace(/\/+$/, '') + '/api' + apiPath;
    const url = `${c.base}/api${apiPath}${qs(query)}`;
    const parsed = new URL(url);
    if (parsed.pathname !== expected || parsed.origin !== baseUrl.origin) throw bad('refused: the request path would leave the intended API endpoint');
    return { c, url };
  }

  async function raw(apiPath, { query, accept = 'application/json', maxBytes = MAX_JSON_BYTES, truncate = false } = {}) {
    const { c, url } = target(apiPath, query);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await fetch(url, { method: 'GET', redirect: 'manual', signal: ctl.signal, headers: { Authorization: `Token ${c.id}:${c.secret}`, Accept: accept } });
    } catch (e) {
      clearTimeout(timer);
      throw fail(`BookStack is not reachable: ${e.name === 'AbortError' ? 'timeout' : e.message}`, 'upstream_unreachable', 502);
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) { clearTimeout(timer); throw fail(`BookStack answered a redirect (${res.status})`, 'bookstack_error', 502); }
    // read the body with a hard cap: either fail (too_large) or cut (truncate) — never buffer more than maxBytes (+ one chunk)
    try {
      const chunks = []; let n = 0; let truncated = false;
      await new Promise((resolve, reject) => {
        res.body.on('data', (d) => {
          if (truncated) return;
          if (n + d.length > maxBytes) {
            if (truncate) { chunks.push(d.slice(0, maxBytes - n)); n = maxBytes; truncated = true; res.body.destroy(); resolve(); return; }
            truncated = true; res.body.destroy(); reject(fail(`BookStack answer is larger than ${maxBytes} bytes`, 'too_large', 413)); return;
          }
          chunks.push(d); n += d.length;
        });
        res.body.on('end', resolve);
        res.body.on('close', resolve);
        res.body.on('error', (e) => (truncated ? resolve() : reject(e)));
      });
      return { res, buf: Buffer.concat(chunks), truncated };
    } catch (e) {
      if (e.code === 'too_large') throw e;
      throw fail(`BookStack answer could not be read: ${e.message}`, 'bookstack_error', 502);
    } finally { clearTimeout(timer); }
  }

  function upstreamError(res, buf) {
    let msg = '';
    try { const j = JSON.parse(buf.toString('utf8')); msg = (j.error && j.error.message) || j.message || ''; if (typeof msg !== 'string') msg = ''; } catch (_e) { msg = ''; }
    if (res.status === 401) return fail('BookStack refused the service token (401): check BOOKSTACK_TOKEN_ID / SECRET and that the token has not expired', 'upstream_auth_error', 502);
    if (res.status === 403) return fail(msg || 'The service account has no permission for this (403)', 'forbidden', 403);
    if (res.status === 404) return fail(msg || 'Not found (or the service account cannot see it)', 'not_found', 404);
    if (res.status === 429) return fail('BookStack rate limit reached (429) — try again in a minute', 'rate_limited', 429);
    if (res.status === 400 || res.status === 422) return fail(`BookStack refused the request (${res.status}): ${msg || buf.toString('utf8').slice(0, 200)}`, 'bookstack_error', 422);
    return fail(msg || `BookStack answered HTTP ${res.status}`, 'bookstack_error', 502);
  }

  /** GET JSON → { data }. */
  async function get(apiPath, query, { maxBytes } = {}) {
    const { res, buf } = await raw(apiPath, { query, maxBytes });
    if (!res.ok) throw upstreamError(res, buf);
    const text = buf.toString('utf8');
    let data;
    try { data = text ? JSON.parse(text) : null; } catch (_e) { throw fail('BookStack answered a non-JSON body', 'bookstack_error', 502); }
    return { data };
  }

  /** GET text export, cut at `cap` bytes: { content, bytes, truncated } (cut on a UTF-8 boundary). */
  async function getText(apiPath, { cap = 256 * 1024 } = {}) {
    const r = await raw(apiPath, { accept: '*/*', maxBytes: cap, truncate: true });
    if (!r.res.ok) throw upstreamError(r.res, r.buf);
    let b = r.buf;
    if (r.truncated) { let end = b.length; while (end > 0 && (b[end - 1] & 0xc0) === 0x80) end--; if (end > 0 && b[end - 1] >= 0xc0) end--; b = b.slice(0, end); }
    return { content: b.toString('utf8'), bytes: r.buf.length, truncated: r.truncated, content_type: r.res.headers.get('content-type') || null };
  }

  /** GET binary, capped: { base64, bytes, content_type } or { too_large } */
  async function getBinary(apiPath, { cap = 1024 * 1024 } = {}) {
    let r;
    try { r = await raw(apiPath, { accept: '*/*', maxBytes: cap }); } catch (e) { if (e.code === 'too_large') return { too_large: true, cap }; throw e; }
    if (!r.res.ok) throw upstreamError(r.res, r.buf);
    return { base64: r.buf.toString('base64'), bytes: r.buf.length, content_type: r.res.headers.get('content-type') || null };
  }

  return { get, getText, getBinary, publicBase: () => config(env).publicBase };
}

module.exports = { createClient, path, v, fail, bad, qs, config };
