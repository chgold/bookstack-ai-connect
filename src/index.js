const express = require('express');
const fetch = require('node-fetch');

/**
 * BookStack sidecar. Auth: API token id + secret from Edit Profile → API
 * Tokens. Sent together as `Authorization: Token <id>:<secret>` — NOT the
 * user's login password. Every endpoint lives under `/api/`.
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
      'Authorization': authHeader(),
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      ...(opts.headers || {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_e) {}
  if (!res.ok) {
    const err = new Error(json?.error?.message || text || `BookStack API ${res.status}`);
    err.statusCode = res.status;
    err.code = 'bookstack_error';
    throw err;
  }
  return json;
}

const tools = [
  {
    name: 'bookstack.getBooks',
    description: 'List books (paged).',
    input_schema: {
      type: 'object',
      properties: {
        count: { type: 'integer', description: 'default 50, max 500' },
        offset: { type: 'integer' },
        sort: { type: 'string', description: 'e.g. "+name" or "-updated_at"' },
      },
    },
    required_scope: 'read',
    handler: async (p) => {
      const qs = new URLSearchParams();
      qs.set('count', String(Math.min(500, p.count || 50)));
      if (p.offset) qs.set('offset', String(p.offset));
      if (p.sort) qs.set('sort', p.sort);
      return bs(`/books?${qs.toString()}`);
    },
  },
  {
    name: 'bookstack.getBook',
    description: 'Fetch a book with its chapters + pages tree.',
    input_schema: {
      type: 'object', required: ['book_id'],
      properties: { book_id: { type: 'integer' } },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/books/${p.book_id}`),
  },
  {
    name: 'bookstack.getChapters',
    description: 'List chapters (across all books, unless filtered by book_id).',
    input_schema: {
      type: 'object',
      properties: {
        book_id: { type: 'integer' },
        count: { type: 'integer' },
        offset: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => {
      const qs = new URLSearchParams();
      qs.set('count', String(Math.min(500, p.count || 50)));
      if (p.offset) qs.set('offset', String(p.offset));
      if (p.book_id) qs.set('filter[book_id]', String(p.book_id));
      return bs(`/chapters?${qs.toString()}`);
    },
  },
  {
    name: 'bookstack.getChapter',
    description: 'Fetch a chapter with its pages.',
    input_schema: {
      type: 'object', required: ['chapter_id'],
      properties: { chapter_id: { type: 'integer' } },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/chapters/${p.chapter_id}`),
  },
  {
    name: 'bookstack.getPages',
    description: 'List pages, filterable by book_id / chapter_id.',
    input_schema: {
      type: 'object',
      properties: {
        book_id: { type: 'integer' },
        chapter_id: { type: 'integer' },
        count: { type: 'integer' },
        offset: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => {
      const qs = new URLSearchParams();
      qs.set('count', String(Math.min(500, p.count || 50)));
      if (p.offset) qs.set('offset', String(p.offset));
      if (p.book_id) qs.set('filter[book_id]', String(p.book_id));
      if (p.chapter_id) qs.set('filter[chapter_id]', String(p.chapter_id));
      return bs(`/pages?${qs.toString()}`);
    },
  },
  {
    name: 'bookstack.getPage',
    description: 'Fetch a page including HTML/markdown content.',
    input_schema: {
      type: 'object', required: ['page_id'],
      properties: { page_id: { type: 'integer' } },
    },
    required_scope: 'read',
    handler: async (p) => bs(`/pages/${p.page_id}`),
  },
  {
    name: 'bookstack.getShelves',
    description: 'List shelves (top-level groupings of books).',
    input_schema: {
      type: 'object',
      properties: { count: { type: 'integer' }, offset: { type: 'integer' } },
    },
    required_scope: 'read',
    handler: async (p) => {
      const qs = new URLSearchParams();
      qs.set('count', String(Math.min(500, p.count || 50)));
      if (p.offset) qs.set('offset', String(p.offset));
      return bs(`/shelves?${qs.toString()}`);
    },
  },
  {
    name: 'bookstack.searchContent',
    description: 'Global content search across books/chapters/pages (BookStack search syntax).',
    input_schema: {
      type: 'object', required: ['query'],
      properties: {
        query: { type: 'string' },
        page: { type: 'integer' },
        count: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => {
      const qs = new URLSearchParams();
      qs.set('query', p.query);
      if (p.page) qs.set('page', String(p.page));
      if (p.count) qs.set('count', String(p.count));
      return bs(`/search?${qs.toString()}`);
    },
  },
  {
    name: 'bookstack.getAttachments',
    description: 'List attachments (files linked to pages).',
    input_schema: {
      type: 'object',
      properties: {
        count: { type: 'integer' },
        offset: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => {
      const qs = new URLSearchParams();
      qs.set('count', String(Math.min(500, p.count || 50)));
      if (p.offset) qs.set('offset', String(p.offset));
      return bs(`/attachments?${qs.toString()}`);
    },
  },
];

function loadPro() {
  try {
    const Pro = require('bookstack-ai-connect-pro');
    return typeof Pro === 'function' ? Pro({ bs }) : (Array.isArray(Pro) ? Pro : []);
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
  app.use(express.json({ limit: '10mb' }));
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
module.exports = { createApp, bs, tools };
