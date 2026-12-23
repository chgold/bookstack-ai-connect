'use strict';
// node --test test/   — unit tests against a fake BookStack (no network). Live run: /workspace/platforms/sidecar-instances/qa/plans/bookstack.js
const test = require('node:test');
const assert = require('node:assert');
const kit = require('../src/lib/servio-sidecar-kit');
const { createApp } = require('../src/index');
const { path, v, qs } = require('../src/services/bookstackApi');
const { fakeUpstream, testUsers, listen, token, call } = require('./helpers');

const B64 = (s) => Buffer.from(s).toString('base64');
function routes(method, url) {
  const u = new URL(url, 'http://x');
  const p = u.pathname;
  if (p === '/api/books') return [200, { data: [{ id: 1, name: 'Handbook' }, { id: 2, name: 'API' }], total: 2 }];
  if (p === '/api/books/1') return [200, { id: 1, type: 'book', name: 'Handbook', contents: [{ type: 'chapter', id: 5, name: 'Onboarding', updated_at: 'x', pages: [{ type: 'page', id: 10, name: 'Welcome' }] }, { type: 'page', id: 11, name: 'On-call' }] }];
  if (p === '/api/books/404') return [404, { error: { message: 'The requested resource could not be found.', code: 404 } }];
  if (p === '/api/books/403') return [403, { error: { message: 'You do not have permission', code: 403 } }];
  if (p === '/api/books/1/export/markdown') return ['raw', 'x'.repeat(5000)];
  if (p === '/api/pages/10') return [200, { id: 10, name: 'Welcome', html: '<p>hi</p>' + 'h'.repeat(3000), raw_html: '<p>RAW</p>', markdown: '# hi', created_by: { id: 1, name: 'A', slug: 'a' }, api_key: 'LEAK' }];
  if (p === '/api/pages') return [200, { data: [{ id: 10, name: 'Welcome' }], total: 1 }];
  if (p === '/api/search') return [200, { data: [{ id: 10, type: 'page', name: 'Welcome' }], total: 1 }];
  if (p === '/api/search/book/1') return [200, { data: [], total: 0 }];
  if (p === '/api/attachments') {
    const id = u.searchParams.get('filter[id]');
    if (id === '1') return [200, { data: [{ id: 1, name: 'Checklist', extension: 'txt', uploaded_to: 11, external: false }], total: 1 }];
    if (id === '2') return [200, { data: [{ id: 2, name: 'Site', extension: '', uploaded_to: 10, external: true }], total: 1 }];
    if (id === '3') return [200, { data: [{ id: 3, name: 'Photo', extension: 'png', uploaded_to: 10, external: false }], total: 1 }];
    if (id === '4') return [200, { data: [{ id: 4, name: 'Big', extension: 'zip', uploaded_to: 10, external: false }], total: 1 }];
    return [200, { data: [], total: 0 }];
  }
  if (p === '/api/attachments/1') return [200, { id: 1, content: B64('attachment text for QA') }];
  if (p === '/api/attachments/2') return [200, { id: 2, content: 'https://example.com/handbook', links: { html: '<a>x</a>' } }];
  if (p === '/api/attachments/3') return [200, { id: 3, content: B64('\x89PNG binary') }];
  if (p === '/api/attachments/4') return [200, { id: 4, content: 'A'.repeat(5000) }];
  if (p === '/api/comments') return [200, { data: [{ id: 1, commentable_id: 10 }, { id: 2, commentable_id: 10 }], total: 2 }];
  if (p === '/api/comments/1') return [200, { id: 1, html: '<p>first</p>', replies: [{ id: 3 }], archived: false, created_by: { id: 1, name: 'A' } }];
  if (p === '/api/comments/2') return [403, { error: { message: 'no' } }];
  if (p === '/api/image-gallery/7') return [200, { id: 7, name: 'office', type: 'gallery', uploaded_to: 10, url: 'http://x/u.png' }];
  if (p === '/api/image-gallery/7/data') return ['raw', 'PNGDATA'];
  if (p === '/api/image-gallery/8') return [200, { id: 8, name: 'big' }];
  if (p === '/api/image-gallery/8/data') return ['raw', 'B'.repeat(5000)];
  if (p === '/api/system') return [200, { version: 'v26.12.1', instance_id: 'i', app_name: 'Wiki', base_url: 'http://x' }];
  if (/^\/api\/(shelves|chapters|pages|attachments|image-gallery)$/.test(p)) return [200, { data: [], total: 3 }];
  return [200, { data: [], total: 0 }];
}
async function setup(maxInline) {
  const up = await fakeUpstream((m, u) => { const r = routes(m, u); return r[0] === 'raw' ? [200, r[1]] : r; });
  const app = createApp({ upstreamEnv: { BOOKSTACK_URL: up.url, BOOKSTACK_TOKEN_ID: 'tid', BOOKSTACK_TOKEN_SECRET: 'tsecret' }, env: {}, dataDir: null, users: testUsers(kit), clients: kit.loadClients({}) });
  const s = await listen(app);
  const tok = await token(s.base, { user: 'reader', scope: 'read' });
  return { up, s, tok, close: () => { s.srv.close(); up.srv.close(); } };
}
const last = (t, pre) => new URL('http://x' + t.up.seen.filter((x) => x.url.startsWith(pre)).pop().url);

test('manifest: 32 read-only tools named bookstack.*, no write / admin tool', async () => {
  const t = await setup();
  try {
    const m = await (await fetch(`${t.s.base}/api/ai-connect/manifest`)).json();
    assert.equal(m.tools.length, 32);
    assert.ok(m.tools.every((x) => x.required_scope === 'read' && x.name.startsWith('bookstack.')));
    assert.ok(!m.tools.some((x) => /create|update|delete|listUsers|getUser|listRoles|getAuditLog|RecycleBin/i.test(x.name)));
  } finally { t.close(); }
});

test('inbound auth: no token → 401; unknown parameter → 422; upstream gets the Token header on GET only, under /api', async () => {
  const t = await setup();
  try {
    assert.equal((await call(t.s.base, 'bookstack.getSystemInfo', null)).status, 401);
    assert.equal((await call(t.s.base, 'bookstack.getBook', t.tok, { book_id: 1, token: 'evil' })).status, 422);
    assert.equal((await call(t.s.base, 'bookstack.getBook', t.tok, { book_id: 1 })).status, 200);
    const req = t.up.seen.filter((x) => x.url === '/api/books/1').pop();
    assert.equal(req.headers.authorization, 'Token tid:tsecret');
    assert.ok(t.up.seen.every((x) => x.method === 'GET' && x.url.startsWith('/api/')));
  } finally { t.close(); }
});

test('input hardening: ids, formats, sorts, tag names refused with 422 before any upstream call', async () => {
  const t = await setup();
  try {
    const bad = [['getBook', { book_id: '1/../../users' }], ['getBook', { book_id: '../x' }], ['getBook', { book_id: '%2e%2e' }], ['getBook', { book_id: 0 }], ['getBook', { book_id: -3 }], ['getPage', { page_id: 'abc' }],
      ['exportBook', { book_id: 1, format: 'pdf' }], ['exportBook', { book_id: 1, format: '../users' }], ['exportPage', { page_id: 1 }], ['listBooks', { sort: 'password' }], ['listBooks', { count: 5000 }], ['listBooks', { offset: -1 }],
      ['listPages', { updated_after: 'yesterday' }], ['listPages', { book_id: '1&x=1' }], ['searchContent', {}], ['searchContent', { query: 'x'.repeat(500) }], ['searchContent', { query: 'a', type: 'user' }],
      ['listContentByTag', { name: 'a]{type:user}[b' }], ['listContentByTag', { name: 'a=b' }], ['listContentByTag', { name: 'a', value: 'x"y' }], ['listComments', { count: 90 }], ['getRevision', { revision_id: '1;2' }],
      ['getPage', { page_id: 1, max_bytes: 10 }], ['listImages', { type: 'x' }], ['readAttachmentContent', { attachment_id: '1/x' }], ['downloadImage', { image_id: '1?x' }]];
    const before = t.up.seen.length;
    for (const [tool, a] of bad) assert.equal((await call(t.s.base, `bookstack.${tool}`, t.tok, a)).status, 422, `${tool} ${JSON.stringify(a)}`);
    assert.equal(t.up.seen.length, before, 'nothing reached the upstream');
  } finally { t.close(); }
});

test('lists: allow-listed filters and sort, paging metadata', async () => {
  const t = await setup();
  try {
    const r = await (await call(t.s.base, 'bookstack.listBooks', t.tok, { name: 'Hand', sort: '-updated_at', count: 2, offset: 0 })).json();
    assert.equal(r.data.total, 2); assert.equal(r.data.count, 2); assert.equal(r.data.has_more, false);
    const u = last(t, '/api/books?');
    assert.equal(u.searchParams.get('filter[name:like]'), '%Hand%'); assert.equal(u.searchParams.get('sort'), '-updated_at'); assert.equal(u.searchParams.get('count'), '2');
    await call(t.s.base, 'bookstack.listPages', t.tok, { book_id: 1, chapter_id: 5, updated_after: '2026-12-01' });
    const p = last(t, '/api/pages?'); assert.equal(p.searchParams.get('filter[book_id]'), '1'); assert.equal(p.searchParams.get('filter[chapter_id]'), '5'); assert.equal(p.searchParams.get('filter[updated_at:gte]'), '2026-12-01');
    await call(t.s.base, 'bookstack.listRecentPages', t.tok, {});
    assert.equal(last(t, '/api/pages?').searchParams.get('sort'), '-updated_at');
  } finally { t.close(); }
});

test('book structure outline; page content is capped, raw_html and secrets are dropped', async () => {
  const t = await setup();
  try {
    const o = (await (await call(t.s.base, 'bookstack.getBookStructure', t.tok, { book_id: 1 })).json()).data;
    assert.equal(o.outline.length, 2); assert.equal(o.outline[0].pages[0].name, 'Welcome'); assert.equal(o.outline[1].name, 'On-call');
    const pg = (await (await call(t.s.base, 'bookstack.getPage', t.tok, { page_id: 10, max_bytes: 1024 })).json()).data;
    assert.equal(pg.raw_html, undefined); assert.equal(pg.api_key, undefined); assert.equal(pg.content_truncated, true); assert.ok(pg.html.length <= 1024);
  } finally { t.close(); }
});

test('text export is cut at max_bytes and flagged', async () => {
  const t = await setup();
  try {
    const r = (await (await call(t.s.base, 'bookstack.exportBook', t.tok, { book_id: 1, format: 'markdown', max_bytes: 2048 })).json()).data;
    assert.equal(r.truncated, true); assert.equal(r.content.length, 2048);
    const r2 = (await (await call(t.s.base, 'bookstack.exportBook', t.tok, { book_id: 1, format: 'markdown' })).json()).data;
    assert.equal(r2.truncated, false); assert.equal(r2.content.length, 5002);
  } finally { t.close(); }
});

test('search: query + type + tag search are composed safely', async () => {
  const t = await setup();
  try {
    await call(t.s.base, 'bookstack.searchContent', t.tok, { query: 'deploy', type: 'page', count: 5, page: 2 });
    const a = last(t, '/api/search?'); assert.equal(a.searchParams.get('query'), 'deploy {type:page}'); assert.equal(a.searchParams.get('count'), '5'); assert.equal(a.searchParams.get('page'), '2');
    await call(t.s.base, 'bookstack.listContentByTag', t.tok, { name: 'team', value: 'eng', type: 'page' });
    assert.equal(last(t, '/api/search?').searchParams.get('query'), '[team=eng] {type:page}');
    assert.equal((await call(t.s.base, 'bookstack.searchInBook', t.tok, { book_id: 1, query: 'x' })).status, 200);
  } finally { t.close(); }
});

test('attachments: text inline as text, binary as base64, link returned as data (never fetched), oversize refused', async () => {
  const t = await setup();
  try {
    const a1 = (await (await call(t.s.base, 'bookstack.readAttachmentContent', t.tok, { attachment_id: 1 })).json()).data;
    assert.equal(a1.encoding, 'utf8'); assert.equal(a1.content, 'attachment text for QA');
    const a3 = (await (await call(t.s.base, 'bookstack.readAttachmentContent', t.tok, { attachment_id: 3 })).json()).data;
    assert.equal(a3.encoding, 'base64'); assert.ok(a3.content_base64);
    const a2 = (await (await call(t.s.base, 'bookstack.getAttachment', t.tok, { attachment_id: 2 })).json()).data;
    assert.equal(a2.link, 'https://example.com/handbook');
    const r2 = (await (await call(t.s.base, 'bookstack.readAttachmentContent', t.tok, { attachment_id: 2 })).json()).data;
    assert.equal(r2.content_included, false);
    assert.equal((await call(t.s.base, 'bookstack.readAttachmentContent', t.tok, { attachment_id: 99 })).status, 404);
    assert.ok(!t.up.seen.some((x) => x.url.includes('example.com')), 'the link was not opened');
  } finally { t.close(); }
});

test('comments: text fetched per comment, one failing comment does not fail the list', async () => {
  const t = await setup();
  try {
    const r = (await (await call(t.s.base, 'bookstack.listComments', t.tok, { page_id: 10 })).json()).data;
    assert.equal(r.items[0].html, '<p>first</p>'); assert.equal(r.items[0].reply_count, 1); assert.ok(r.items[1].text_error);
    const r2 = (await (await call(t.s.base, 'bookstack.listComments', t.tok, { page_id: 10, include_text: false })).json()).data;
    assert.equal(r2.items[0].html, undefined);
    assert.equal(last(t, '/api/comments?').searchParams.get('filter[commentable_id]'), '10');
  } finally { t.close(); }
});

test('images: metadata + data; counts; system info', async () => {
  const t = await setup();
  try {
    const d = (await (await call(t.s.base, 'bookstack.downloadImage', t.tok, { image_id: 7 })).json()).data;
    assert.equal(d.content_included, true); assert.equal(Buffer.from(d.content_base64, 'base64').toString(), '"PNGDATA"');
    const dd = (await (await call(t.s.base, 'bookstack.downloadImage', t.tok, { image_id: 8 })).json()).data;
    assert.equal(dd.content_included, true);
    const c = (await (await call(t.s.base, 'bookstack.countContent', t.tok, {})).json()).data;
    assert.equal(c.books, 2); assert.equal(c.pages, 1); assert.equal(c.images, 3);
    assert.equal((await (await call(t.s.base, 'bookstack.getSystemInfo', t.tok, {})).json()).data.version, 'v26.12.1');
  } finally { t.close(); }
});

test('upstream errors map to clean answers: 404 not_found, 403 forbidden, unreachable 502', async () => {
  const t = await setup();
  try {
    assert.equal((await call(t.s.base, 'bookstack.getBook', t.tok, { book_id: 404 })).status, 404);
    assert.equal((await call(t.s.base, 'bookstack.getBook', t.tok, { book_id: 403 })).status, 403);
    t.up.srv.close();
    assert.equal((await call(t.s.base, 'bookstack.getBook', t.tok, { book_id: 1 })).status, 502);
  } finally { t.s.srv.close(); }
});

test('path builder: segments only, query helper skips empties', () => {
  assert.equal(path('books', { one: v.int(12, 'id') }, 'export', 'markdown'), '/books/12/export/markdown');
  assert.throws(() => v.int('1/2', 'id')); assert.throws(() => path({ x: 1 }));
  assert.equal(qs({ a: 1, b: '', c: undefined, d: 'x y' }), '?a=1&d=x+y');
});
