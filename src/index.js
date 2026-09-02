const express = require('express');
const fetch = require('node-fetch');

/**
 * BookStack sidecar. Auth: API token id + secret from Edit Profile → API
 * Tokens. Sent together as `Authorization: Token <id>:<secret>` — NOT the
 * user's login password. Every endpoint lives under /api/.
 *
 * Coverage: 30 read tools — shelves (3), books (5), chapters (3), pages (5),
 * users (4), roles (3), attachments (2), images (2), search/audit (3).
 * Combined with Pro (25) = 55 tools per Plugin Tool Coverage Standard v1.
 */
function baseUrl() {
  const u = process.env.BOOKSTACK_BASE_URL;
  if (!u) throw new Error('BOOKSTACK_BASE_URL not set');
  return u.replace(/\/$/, '');
}
function authHeader() {
  const id = process.env.BOOKSTACK_TOKEN_ID;
  const secret = process.env.BOOKSTACK_TOKEN_SECRET;
  if (!id || !secret) throw new Error('BOOKSTACK_TOKEN_ID / BOOKSTACK_TOKEN_SECRET not set');
  return `Token ${id}:${secret}`;
}
async function bs(path, opts = {}) {
  const res = await fetch(`${baseUrl()}/api${path}`, {
    method: opts.method || 'GET',
    headers: {
      Authorization: authHeader(),
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(opts.headers || {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_e) { json = { raw: text }; }
  if (!res.ok) {
    const err = new Error(json?.error?.message || text || `BookStack ${res.status}`);
    err.statusCode = res.status;
    err.code = 'bookstack_error';
    throw err;
  }
  return json;
}
function qs(params) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null || v === '') continue;
    if (typeof v === 'object') {
      for (const [sk, sv] of Object.entries(v)) q.set(`${k}[${sk}]`, String(sv));
    } else q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

const tools = [
  // ── Shelves (3) ───────────────────────────────────────────────────
  {
    name: 'bookstack.getShelves',
    description: 'List bookshelves.',
    input_schema: {
      type: 'object',
      properties: {
        count: { type: 'integer' },
        offset: { type: 'integer' },
        sort: { type: 'string' },
        filter: { type: 'object' },
      },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/shelves${qs(p)}`),
  },
  {
    name: 'bookstack.getShelf',
    description: 'Fetch a bookshelf with its books.',
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'integer' } },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/shelves/${p.id}`),
  },
  {
    name: 'bookstack.exportShelf',
    description: 'Export a shelf to html | pdf | plaintext | markdown.',
    input_schema: {
      type: 'object', required: ['id', 'format'],
      properties: {
        id: { type: 'integer' },
        format: { type: 'string', description: 'html | pdf | plaintext | markdown' },
      },
    },
    required_scope: 'read',
    handler: async (p) => {
      const res = await fetch(`${baseUrl()}/api/shelves/${p.id}/export/${p.format}`, {
        headers: { Authorization: authHeader() },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return p.format === 'pdf'
        ? { format: p.format, base64: Buffer.from(await res.arrayBuffer()).toString('base64') }
        : { format: p.format, content: await res.text() };
    },
  },

  // ── Books (5) ─────────────────────────────────────────────────────
  {
    name: 'bookstack.getBooks',
    description: 'List books.',
    input_schema: {
      type: 'object',
      properties: {
        count: { type: 'integer' },
        offset: { type: 'integer' },
        sort: { type: 'string' },
        filter: { type: 'object' },
      },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/books${qs(p)}`),
  },
  {
    name: 'bookstack.getBook',
    description: 'Fetch a book by id with chapters/pages summary.',
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'integer' } },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/books/${p.id}`),
  },
  {
    name: 'bookstack.getBookChapters',
    description: 'Chapters inside a book.',
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'integer' } },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/chapters${qs({ filter: { book_id: p.id } })}`),
  },
  {
    name: 'bookstack.getBookPages',
    description: 'Pages inside a book.',
    input_schema: {
      type: 'object', required: ['id'],
      properties: {
        id: { type: 'integer' },
        count: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/pages${qs({ filter: { book_id: p.id }, count: p.count })}`),
  },
  {
    name: 'bookstack.exportBook',
    description: 'Export a book to html | pdf | plaintext | markdown.',
    input_schema: {
      type: 'object', required: ['id', 'format'],
      properties: {
        id: { type: 'integer' },
        format: { type: 'string' },
      },
    },
    required_scope: 'read',
    handler: async (p) => {
      const res = await fetch(`${baseUrl()}/api/books/${p.id}/export/${p.format}`, {
        headers: { Authorization: authHeader() },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return p.format === 'pdf'
        ? { format: p.format, base64: Buffer.from(await res.arrayBuffer()).toString('base64') }
        : { format: p.format, content: await res.text() };
    },
  },

  // ── Chapters (3) ──────────────────────────────────────────────────
  {
    name: 'bookstack.getChapters',
    description: 'List chapters (across all books).',
    input_schema: {
      type: 'object',
      properties: {
        count: { type: 'integer' },
        offset: { type: 'integer' },
        filter: { type: 'object' },
      },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/chapters${qs(p)}`),
  },
  {
    name: 'bookstack.getChapter',
    description: 'Fetch a chapter with its pages.',
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'integer' } },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/chapters/${p.id}`),
  },
  {
    name: 'bookstack.exportChapter',
    description: 'Export a chapter to html | pdf | plaintext | markdown.',
    input_schema: {
      type: 'object', required: ['id', 'format'],
      properties: {
        id: { type: 'integer' },
        format: { type: 'string' },
      },
    },
    required_scope: 'read',
    handler: async (p) => {
      const res = await fetch(`${baseUrl()}/api/chapters/${p.id}/export/${p.format}`, {
        headers: { Authorization: authHeader() },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return p.format === 'pdf'
        ? { format: p.format, base64: Buffer.from(await res.arrayBuffer()).toString('base64') }
        : { format: p.format, content: await res.text() };
    },
  },

  // ── Pages (5) ─────────────────────────────────────────────────────
  {
    name: 'bookstack.getPages',
    description: 'List pages.',
    input_schema: {
      type: 'object',
      properties: {
        count: { type: 'integer' },
        offset: { type: 'integer' },
        filter: { type: 'object' },
        sort: { type: 'string' },
      },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/pages${qs(p)}`),
  },
  {
    name: 'bookstack.getPage',
    description: 'Fetch a page (with HTML + markdown).',
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'integer' } },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/pages/${p.id}`),
  },
  {
    name: 'bookstack.getPageRevisions',
    description: 'Revision history of a page.',
    input_schema: {
      type: 'object',
      properties: {
        count: { type: 'integer' },
        filter: { type: 'object', description: 'e.g. { page_id: 5 }' },
      },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/page-revisions${qs(p)}`),
  },
  {
    name: 'bookstack.getRevision',
    description: 'Fetch a specific revision (with html content).',
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'integer' } },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/page-revisions/${p.id}`),
  },
  {
    name: 'bookstack.exportPage',
    description: 'Export a page to html | pdf | plaintext | markdown.',
    input_schema: {
      type: 'object', required: ['id', 'format'],
      properties: {
        id: { type: 'integer' },
        format: { type: 'string' },
      },
    },
    required_scope: 'read',
    handler: async (p) => {
      const res = await fetch(`${baseUrl()}/api/pages/${p.id}/export/${p.format}`, {
        headers: { Authorization: authHeader() },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return p.format === 'pdf'
        ? { format: p.format, base64: Buffer.from(await res.arrayBuffer()).toString('base64') }
        : { format: p.format, content: await res.text() };
    },
  },

  // ── Users (4) ────────────────────────────────────────────────────
  {
    name: 'bookstack.getUsers',
    description: 'List users.',
    input_schema: {
      type: 'object',
      properties: {
        count: { type: 'integer' },
        offset: { type: 'integer' },
        filter: { type: 'object' },
      },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/users${qs(p)}`),
  },
  {
    name: 'bookstack.getUser',
    description: 'Fetch a user by id.',
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'integer' } },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/users/${p.id}`),
  },
  {
    name: 'bookstack.searchUsers',
    description: 'Convenience: filter users by email or name.',
    input_schema: {
      type: 'object', required: ['q'],
      properties: {
        q: { type: 'string' },
        count: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/users${qs({ filter: { name: `${p.q}`, email: `${p.q}` }, count: p.count })}`),
  },
  {
    name: 'bookstack.getMe',
    description: 'Profile of the current API token owner.',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => {
      // BookStack has no /me endpoint; fall back to matching by API key owner id.
      // We probe /users?filter[external_auth_id]= (empty) and pick the me record via /users/{tokenId}.
      // As a robust minimum, return the first user whose email matches BOOKSTACK_ME_EMAIL if set.
      const me = process.env.BOOKSTACK_ME_EMAIL;
      if (me) return bs(`/users${qs({ filter: { email: me } })}`);
      return { note: 'BookStack API does not expose /me. Set BOOKSTACK_ME_EMAIL to auto-resolve.' };
    },
  },

  // ── Roles (3) ────────────────────────────────────────────────────
  {
    name: 'bookstack.getRoles',
    description: 'List roles.',
    input_schema: {
      type: 'object',
      properties: {
        count: { type: 'integer' },
        offset: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/roles${qs(p)}`),
  },
  {
    name: 'bookstack.getRole',
    description: 'Fetch a role by id (with permissions + users).',
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'integer' } },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/roles/${p.id}`),
  },
  {
    name: 'bookstack.getRolePermissions',
    description: "Convenience: a role's permission list.",
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'integer' } },
    },
    required_scope: 'read',
    handler: async (p) => {
      const r = await bs(`/roles/${p.id}`);
      return { permissions: r?.permissions || [] };
    },
  },

  // ── Attachments / Images (4) ─────────────────────────────────────
  {
    name: 'bookstack.getAttachments',
    description: 'List attachments (files linked to pages).',
    input_schema: {
      type: 'object',
      properties: {
        count: { type: 'integer' },
        filter: { type: 'object', description: 'e.g. { uploaded_to: pageId }' },
      },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/attachments${qs(p)}`),
  },
  {
    name: 'bookstack.getAttachment',
    description: 'Fetch attachment metadata (content is base64-encoded).',
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'integer' } },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/attachments/${p.id}`),
  },
  {
    name: 'bookstack.getImages',
    description: 'List images (image gallery items).',
    input_schema: {
      type: 'object',
      properties: {
        count: { type: 'integer' },
        filter: { type: 'object' },
      },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/image-gallery${qs(p)}`),
  },
  {
    name: 'bookstack.getImage',
    description: 'Fetch image metadata + URL.',
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'integer' } },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/image-gallery/${p.id}`),
  },

  // ── Search / Audit / Recycle (3) ─────────────────────────────────
  {
    name: 'bookstack.searchContent',
    description: 'Full-text search across shelves/books/chapters/pages.',
    input_schema: {
      type: 'object', required: ['query'],
      properties: {
        query: { type: 'string' },
        count: { type: 'integer' },
        page: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/search${qs(p)}`),
  },
  {
    name: 'bookstack.getAuditLog',
    description: 'Audit log entries.',
    input_schema: {
      type: 'object',
      properties: {
        count: { type: 'integer' },
        filter: { type: 'object' },
      },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/audit-log${qs(p)}`),
  },
  {
    name: 'bookstack.getRecycleBin',
    description: 'Items in the recycle bin.',
    input_schema: {
      type: 'object',
      properties: {
        count: { type: 'integer' },
        filter: { type: 'object' },
      },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/recycle-bin${qs(p)}`),
  },
];

function loadPro() {
  try {
    const Pro = require('bookstack-ai-connect-pro');
    return typeof Pro === 'function' ? Pro({ bs, qs, baseUrl, authHeader }) : (Array.isArray(Pro) ? Pro : []);
  } catch (_e) { return []; }
}
function buildManifest(all) {
  return {
    protocol: 'servio/1.0',
    plugin: { slug: 'bookstack-ai-connect', name: 'BookStack AI Connect', version: require('../package.json').version },
    tools: all.map(t => ({ name: t.name, description: t.description, input_schema: t.input_schema, required_scope: t.required_scope })),
  };
}
function createApp() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  const all = [...tools, ...loadPro()];
  const byName = Object.fromEntries(all.map(t => [t.name, t]));
  app.get('/api/aiconnect-manifest', (req, res) => res.json(buildManifest(all)));
  app.post('/api/aiconnect-tools/:name', async (req, res) => {
    const t = byName[req.params.name];
    if (!t) return res.status(404).json({ success: false, code: 'not_found', error: 'Tool not found' });
    try { res.json({ success: true, data: await t.handler(req.body || {}) }); }
    catch (err) { res.status(err.statusCode || 500).json({ success: false, code: err.code || 'error', error: err.message }); }
  });
  app.get('/health', (req, res) => res.json({ ok: true, tools: all.length }));
  return app;
}
if (require.main === module) {
  const port = Number(process.env.PORT || 3111);
  createApp().listen(port, '0.0.0.0', () => console.log(`BookStack AI Connect on ${port}`));
}
module.exports = { createApp, bs, qs, tools };
