'use strict';
/**
 * BookStack AI Connect — core (free) tools. READ ONLY: every tool has required_scope 'read' and only sends GET requests.
 * Write / delete / admin tools belong to bookstack-ai-connect-pro (separate package; its writes need the user confirmation, SEC-19).
 * Built against BookStack v26.12.1 (REST /api) — Deep Research round 437; every endpoint was called live with an API token of a
 * NON-admin service user (role "AI Reader": API access + view-all + revision-view-all). The admin-only endpoints (users, roles, audit log,
 * recycle bin, content permissions) answer 403 for such an account — the 1.x tools for them are deprecated in the core.
 *
 * Every id goes through the validators in services/bookstackApi.js and is encoded per segment; formats / sorts / types come from lists; query
 * parameters only from the per-tool allow-lists. What a tool shows is exactly what the service account sees in BookStack (entity permissions are
 * enforced by BookStack itself): restricted shelves / books / chapters / pages answer 404 and are missing from lists, search, exports, comments,
 * attachments, images and revisions, like in the BookStack UI.
 */
const { path, v, bad, fail } = require('./services/bookstackApi');

const SECRET_KEYS = new Set(['password', 'secret', 'token', 'token_id', 'api_key', 'access_token', 'refresh_token', 'totp_secret', 'mfa_secret']);
const URL_USERINFO = /^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/i;
function redact(x) {
  if (Array.isArray(x)) return x.map(redact);
  if (x && typeof x === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(x)) if (!SECRET_KEYS.has(k)) out[k] = redact(val);
    return out;
  }
  if (typeof x === 'string' && URL_USERINFO.test(x)) return x.replace(URL_USERINFO, '$1');
  return x;
}

const CTRL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/; // eslint-disable-line no-control-regex
function str(p, k, max = 200) {
  const val = p[k];
  if (val === undefined || val === null || val === '') return undefined;
  if (typeof val !== 'string' || val.length > max) throw bad(`${k} must be a string of at most ${max} characters`);
  if (CTRL.test(val)) throw bad(`${k} contains control characters`);
  return val;
}
function req(p, k) { if (p[k] === undefined || p[k] === null || p[k] === '') throw bad(`${k} is required`); return p[k]; }
const one = (x) => ({ one: x });
function lim(p, def = 25, max = 100) {
  const count = p.count === undefined ? def : Number(p.count);
  const offset = p.offset === undefined ? 0 : Number(p.offset);
  if (!Number.isInteger(count) || count < 1 || count > max) throw bad(`count must be 1..${max}`);
  if (!Number.isInteger(offset) || offset < 0 || offset > 1000000) throw bad('offset must be an integer ≥ 0');
  return { count, offset };
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})?)?$/;
function date(p, k) { const s = str(p, k, 40); if (s === undefined) return undefined; if (!DATE_RE.test(s)) throw bad(`${k} must be a date like 2026-12-01 or 2026-12-01T10:00:00Z`); return s; }

function sortParam(p, allowed) {
  if (p.sort === undefined || p.sort === null || p.sort === '') return undefined;
  const s = String(p.sort);
  const field = s.replace(/^[+-]/, '');
  if (!allowed.includes(field)) throw bad(`sort must be one of: ${allowed.join(', ')} (prefix - for descending, e.g. -updated_at)`);
  return s.startsWith('-') ? s : '+' + field;
}
function capText(text, max) {
  if (typeof text !== 'string') return { value: text, truncated: false };
  if (Buffer.byteLength(text) <= max) return { value: text, truncated: false };
  let end = max; const b = Buffer.from(text);
  while (end > 0 && (b[end] & 0xc0) === 0x80) end--;
  return { value: b.slice(0, end).toString('utf8'), truncated: true };
}
const notFound = (m = 'Not found (or the service account cannot see it)') => fail(m, 'not_found', 404);

const FORMATS = ['markdown', 'plaintext', 'html'];
const SORT_BASE = ['id', 'name', 'created_at', 'updated_at'];
const TYPES = ['page', 'chapter', 'book', 'bookshelf'];

const S = {
  id: (what) => ({ type: 'integer', description: `${what} id` }),
  count: { type: 'integer', description: 'items to return (default 25, max 100)' },
  offset: { type: 'integer', description: 'items to skip (default 0)' },
  sort: { type: 'string', description: 'sort field, prefix - for descending, e.g. -updated_at (id, name, created_at, updated_at)' },
  name: { type: 'string', description: 'name contains' },
  format: { type: 'string', enum: FORMATS, description: 'markdown | plaintext | html' },
  max_bytes: { type: 'integer', description: 'cut the text at this size (default 262144, max 1048576)' },
};
const PAGE = { count: S.count, offset: S.offset };

function normList(r, li) {
  const items = Array.isArray(r.data && r.data.data) ? r.data.data : [];
  const total = r.data && Number.isFinite(r.data.total) ? r.data.total : items.length;
  return { total, count: items.length, offset: li ? li.offset : 0, has_more: li ? li.offset + items.length < total : false, items: redact(items) };
}

function tools(api, { maxInline = 1024 * 1024 } = {}) {
  const T = [];
  const add = (name, description, properties, required, handler) => T.push({
    name: `bookstack.${name}`,
    description,
    required_scope: 'read',
    input_schema: { type: 'object', properties, required, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false },
    handler: async (params) => {
      const p = params || {};
      for (const k of Object.keys(p)) if (!Object.prototype.hasOwnProperty.call(properties, k) && k !== 'confirmation_id') throw bad(`unknown parameter: ${k}`);
      return handler(p);
    },
  });
  const g = (pth, q, o) => api.get(path(...pth), q, o);
  const id = (p, k) => one(v.int(req(p, k), k));
  const maxB = (p) => { if (p.max_bytes === undefined) return 256 * 1024; const n = Number(p.max_bytes); if (!Number.isInteger(n) || n < 1024 || n > 1024 * 1024) throw bad('max_bytes must be 1024..1048576'); return n; };

  async function list(route, p, { filters = {}, sorts = SORT_BASE } = {}) {
    const li = lim(p);
    const q = { count: li.count, offset: li.offset, sort: sortParam(p, sorts) };
    for (const [k, val] of Object.entries(filters)) if (val !== undefined) q[k] = val;
    return normList(await g(route, q), li);
  }
  const nameFilter = (p) => { const n = str(p, 'name', 100); return n === undefined ? undefined : `%${n}%`; };

  // ── shelves ────────────────────────────────────────────────────────────────────────────────────────────────────
  add('listShelves', 'List the shelves the account can see: name, description and dates. Supports paging, sorting and a name filter.',
    { name: S.name, sort: S.sort, ...PAGE }, [], (p) => list(['shelves'], p, { filters: { 'filter[name:like]': nameFilter(p) } }));
  add('getShelf', 'Get one shelf with its books (only the books the account can see), tags and cover.', { shelf_id: S.id('shelf') }, ['shelf_id'], async (p) => redact((await g(['shelves', id(p, 'shelf_id')])).data));

  // ── books ──────────────────────────────────────────────────────────────────────────────────────────────────────
  add('listBooks', 'List the books the account can see: name, description and dates. Supports paging, sorting and a name filter.',
    { name: S.name, sort: S.sort, ...PAGE }, [], (p) => list(['books'], p, { filters: { 'filter[name:like]': nameFilter(p) } }));
  add('getBook', 'Get one book with its table of contents (chapters with their pages, and loose pages, in order — only what the account can see), tags and dates.',
    { book_id: S.id('book') }, ['book_id'], async (p) => redact((await g(['books', id(p, 'book_id')])).data));
  add('getBookStructure', 'Get the full tree of a book as a compact outline (chapters with their pages, and loose pages): ids, names and types only. Use it to decide what to read next.',
    { book_id: S.id('book') }, ['book_id'], async (p) => {
      const b = (await g(['books', id(p, 'book_id')])).data || {};
      const item = (x) => ({ type: x.type, id: x.id, name: x.name, updated_at: x.updated_at });
      return { book_id: b.id, name: b.name, outline: (b.contents || []).map((x) => (x.type === 'chapter' ? { ...item(x), pages: (x.pages || []).map(item) } : item(x))) };
    });
  add('exportBook', 'Export a whole book as text (markdown, plain text or html), cut at max_bytes (default 256 KB) — to summarise or search a full book.',
    { book_id: S.id('book'), format: S.format, max_bytes: S.max_bytes }, ['book_id', 'format'], async (p) => {
      const f = v.enumOf(req(p, 'format'), 'format', FORMATS);
      return { book_id: Number(p.book_id), format: f, ...(await api.getText(path('books', id(p, 'book_id'), 'export', f), { cap: maxB(p) })) };
    });

  // ── chapters ───────────────────────────────────────────────────────────────────────────────────────────────────
  add('listChapters', 'List the chapters the account can see, optionally of one book: name, description and dates. Supports paging, sorting and a name filter.',
    { book_id: S.id('book (optional)'), name: S.name, sort: S.sort, ...PAGE }, [], (p) => list(['chapters'], p, { filters: { 'filter[book_id]': p.book_id === undefined ? undefined : v.int(p.book_id, 'book_id'), 'filter[name:like]': nameFilter(p) } }));
  add('getChapter', 'Get one chapter with its pages (only the pages the account can see), tags and dates.', { chapter_id: S.id('chapter') }, ['chapter_id'], async (p) => redact((await g(['chapters', id(p, 'chapter_id')])).data));
  add('exportChapter', 'Export a chapter as text (markdown, plain text or html), cut at max_bytes (default 256 KB).',
    { chapter_id: S.id('chapter'), format: S.format, max_bytes: S.max_bytes }, ['chapter_id', 'format'], async (p) => {
      const f = v.enumOf(req(p, 'format'), 'format', FORMATS);
      return { chapter_id: Number(p.chapter_id), format: f, ...(await api.getText(path('chapters', id(p, 'chapter_id'), 'export', f), { cap: maxB(p) })) };
    });

  // ── pages ──────────────────────────────────────────────────────────────────────────────────────────────────────
  const PAGE_SORT = [...SORT_BASE, 'priority'];
  const pageFilters = (p) => ({
    'filter[book_id]': p.book_id === undefined ? undefined : v.int(p.book_id, 'book_id'),
    'filter[chapter_id]': p.chapter_id === undefined ? undefined : v.int(p.chapter_id, 'chapter_id'),
    'filter[name:like]': nameFilter(p),
    'filter[updated_at:gte]': date(p, 'updated_after'),
  });
  const PAGE_FILTER_SCHEMA = { book_id: S.id('book (optional)'), chapter_id: S.id('chapter (optional)'), name: S.name, updated_after: { type: 'string', description: 'only pages updated on or after this date, e.g. 2026-12-01' } };
  add('listPages', 'List the pages the account can see, optionally of one book or chapter: name, dates and draft / template flags. Supports paging, sorting and filters (name contains, updated after).',
    { ...PAGE_FILTER_SCHEMA, sort: { type: 'string', description: S.sort.description + ', priority' }, ...PAGE }, [], (p) => list(['pages'], p, { filters: pageFilters(p), sorts: PAGE_SORT }));
  add('listRecentPages', 'List the most recently updated pages the account can see, newest first — for "what changed lately" questions. Optionally limited to one book.',
    { book_id: S.id('book (optional)'), ...PAGE }, [], (p) => { const li = lim(p, 10, 100); return list(['pages'], { ...p, count: li.count, sort: '-updated_at' }, { filters: { 'filter[book_id]': p.book_id === undefined ? undefined : v.int(p.book_id, 'book_id') } }); });
  add('getPage', 'Get one page in full: HTML and markdown content (cut at max_bytes each), tags, book / chapter, creator, revision count and comments.',
    { page_id: S.id('page'), max_bytes: S.max_bytes }, ['page_id'], async (p) => {
      const cap = maxB(p); const d = (await g(['pages', id(p, 'page_id')])).data || {};
      const out = { ...d }; delete out.raw_html;
      const h = capText(out.html, cap); out.html = h.value; const m = capText(out.markdown, cap); out.markdown = m.value;
      out.content_truncated = h.truncated || m.truncated;
      return redact(out);
    });
  add('exportPage', 'Export one page as text (markdown, plain text or html), cut at max_bytes (default 256 KB).',
    { page_id: S.id('page'), format: S.format, max_bytes: S.max_bytes }, ['page_id', 'format'], async (p) => {
      const f = v.enumOf(req(p, 'format'), 'format', FORMATS);
      return { page_id: Number(p.page_id), format: f, ...(await api.getText(path('pages', id(p, 'page_id'), 'export', f), { cap: maxB(p) })) };
    });

  // ── search / tags ──────────────────────────────────────────────────────────────────────────────────────────────
  const SEARCH_HELP = 'BookStack search: words, "exact phrase", -excluded, [tag] or [tag=value], {type:page|chapter|book|bookshelf}, {in_name:x}, {updated_after:2026-12-01}, {created_by:me}';
  const searchQuery = (p) => { const q = str(p, 'query', 400); if (!q) throw bad('query is required'); return q; };
  const searchOut = (r, li) => ({ ...normList(r, li), offset: undefined, page: li.page });
  const sp = (p) => { const count = p.count === undefined ? 20 : Number(p.count); const page = p.page === undefined ? 1 : Number(p.page); if (!Number.isInteger(count) || count < 1 || count > 100) throw bad('count must be 1..100'); if (!Number.isInteger(page) || page < 1 || page > 10000) throw bad('page must be 1..10000'); return { count, page }; };
  add('searchContent', 'Search the whole wiki with the BookStack search syntax; returns shelves, books, chapters and pages the account can see, with a text preview and matching tags.',
    { query: { type: 'string', description: SEARCH_HELP }, type: { type: 'string', enum: TYPES, description: 'limit to one content type' }, count: { type: 'integer', description: 'results per page (default 20, max 100)' }, page: { type: 'integer', description: 'page number (default 1)' } }, ['query'], async (p) => {
      let q = searchQuery(p); if (p.type !== undefined) q += ` {type:${v.enumOf(p.type, 'type', TYPES)}}`;
      const li = sp(p); return searchOut(await g(['search'], { query: q, count: li.count, page: li.page }), li);
    });
  add('searchInBook', 'Search inside one book (same syntax); returns the chapters and pages of that book the account can see.',
    { book_id: S.id('book'), query: { type: 'string', description: SEARCH_HELP }, count: { type: 'integer' }, page: { type: 'integer' } }, ['book_id', 'query'], async (p) => {
      const li = sp(p); return searchOut(await g(['search', 'book', id(p, 'book_id')], { query: searchQuery(p), count: li.count, page: li.page }), li);
    });
  add('searchInChapter', 'Search inside one chapter (same syntax); returns the pages of that chapter the account can see.',
    { chapter_id: S.id('chapter'), query: { type: 'string', description: SEARCH_HELP }, count: { type: 'integer' }, page: { type: 'integer' } }, ['chapter_id', 'query'], async (p) => {
      const li = sp(p); return searchOut(await g(['search', 'chapter', id(p, 'chapter_id')], { query: searchQuery(p), count: li.count, page: li.page }), li);
    });
  const TAGTXT = /^[^[\]{}"\\]+$/;
  add('listContentByTag', 'List the content that carries a tag (name, or name and value), optionally of one type (page, chapter, book, bookshelf).',
    { name: { type: 'string', description: 'tag name' }, value: { type: 'string', description: 'tag value (optional)' }, type: { type: 'string', enum: TYPES, description: 'content type (optional)' }, count: { type: 'integer' }, page: { type: 'integer' } }, ['name'], async (p) => {
      const n = str(p, 'name', 100); const val = str(p, 'value', 100);
      if (!n || !TAGTXT.test(n) || n.includes('=')) throw bad('name must be a plain tag name (no brackets, braces, quotes or =)');
      if (val !== undefined && !TAGTXT.test(val)) throw bad('value must be plain text (no brackets, braces or quotes)');
      let q = val === undefined ? `[${n}]` : `[${n}=${val}]`; if (p.type !== undefined) q += ` {type:${v.enumOf(p.type, 'type', TYPES)}}`;
      const li = sp(p); return searchOut(await g(['search'], { query: q, count: li.count, page: li.page }), li);
    });
  add('listTagNames', 'List the tag names used on content the account can see, with usage counts per content type — shows how the wiki is organised.',
    { ...PAGE }, [], async (p) => { const li = lim(p, 50, 100); return normList(await g(['tags', 'names'], { count: li.count, offset: li.offset }), li); });
  add('listTagValues', 'List the values of one tag name with usage counts per content type.',
    { name: { type: 'string', description: 'tag name' }, ...PAGE }, ['name'], async (p) => {
      const n = str(p, 'name', 100); if (!n) throw bad('name is required'); const li = lim(p, 50, 100);
      return normList(await g(['tags', 'values-for-name'], { name: n, count: li.count, offset: li.offset }), li);
    });

  // ── revisions ──────────────────────────────────────────────────────────────────────────────────────────────────
  add('listPageRevisions', 'List the saved revisions of a page (number, name, change note, author, date). Needs the revision-view permission on the service account.',
    { page_id: S.id('page'), ...PAGE }, ['page_id'], async (p) => {
      const li = lim(p, 25, 100);
      return normList(await g(['revisions'], { 'filter[page_id]': v.int(req(p, 'page_id'), 'page_id'), sort: '-id', count: li.count, offset: li.offset }), li);
    });
  add('getRevision', 'Get one revision of a page with its HTML and markdown content (cut at max_bytes each).',
    { revision_id: S.id('revision'), max_bytes: S.max_bytes }, ['revision_id'], async (p) => {
      const cap = maxB(p); const d = (await g(['revisions', id(p, 'revision_id')])).data || {}; const out = { ...d };
      const h = capText(out.html, cap); out.html = h.value; const m = capText(out.markdown, cap); out.markdown = m.value; out.content_truncated = h.truncated || m.truncated;
      return redact(out);
    });
  add('getRevisionChanges', 'Get the HTML diff between a revision and the one before it — shows what an edit changed.',
    { revision_id: S.id('revision'), max_bytes: S.max_bytes }, ['revision_id'], async (p) => {
      const cap = maxB(p); const d = (await g(['revisions', id(p, 'revision_id'), 'changes'])).data || {}; const h = capText(d.html_diff, cap);
      return { revision_id: Number(p.revision_id), previous_revision_id: d.previous_revision_id, html_diff: h.value, content_truncated: h.truncated };
    });

  // ── attachments ────────────────────────────────────────────────────────────────────────────────────────────────
  add('listAttachments', 'List the files and links attached to pages the account can see, optionally of one page: name, extension, whether it is a link, uploader and dates.',
    { page_id: S.id('page (optional)'), ...PAGE }, [], (p) => list(['attachments'], p, { filters: { 'filter[uploaded_to]': p.page_id === undefined ? undefined : v.int(p.page_id, 'page_id') }, sorts: ['id', 'name', 'created_at', 'updated_at', 'extension'] }));
  add('getAttachment', 'Get one attachment: name, extension, page, uploader, dates and — for a link attachment — the link address (never opened by the sidecar). File content: readAttachmentContent.',
    { attachment_id: S.id('attachment') }, ['attachment_id'], async (p) => {
      const a = one(v.int(req(p, 'attachment_id'), 'attachment_id'));
      const l = ((await g(['attachments'], { 'filter[id]': a.one, count: 1 })).data || {}).data || [];
      if (!l.length) throw notFound();
      const m = l[0];
      if (m.external) { const d = (await g(['attachments', a])).data || {}; return redact({ ...m, link: d.content, links: d.links, created_by: d.created_by, updated_by: d.updated_by }); }
      return redact(m);
    });
  const TEXT_EXT = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'xml', 'yaml', 'yml', 'log', 'html', 'htm', 'ini', 'conf', 'rst', 'tex', 'sql', 'js', 'css', 'py', 'sh']);
  add('readAttachmentContent', 'Read the content of an uploaded attachment (size-capped at 1 MB): text files come back as text, other files as base64. Link attachments have no content (use getAttachment).',
    { attachment_id: S.id('attachment') }, ['attachment_id'], async (p) => {
      const a = one(v.int(req(p, 'attachment_id'), 'attachment_id'));
      const l = ((await g(['attachments'], { 'filter[id]': a.one, count: 1 })).data || {}).data || [];
      if (!l.length) throw notFound();
      const m = l[0]; const out = { id: m.id, name: m.name, extension: m.extension, uploaded_to: m.uploaded_to };
      if (m.external) return { ...out, content_included: false, reason: 'this is a link attachment, not a file (use getAttachment)' };
      let d;
      try { d = (await g(['attachments', a], undefined, { maxBytes: Math.ceil(maxInline * 4 / 3) + 65536 })).data || {}; } catch (e) { if (e.code === 'too_large') return { ...out, content_included: false, reason: `larger than ${maxInline} bytes` }; throw e; }
      const buf = Buffer.from(String(d.content || ''), 'base64');
      if (buf.length > maxInline) return { ...out, content_included: false, reason: `larger than ${maxInline} bytes` };
      if (TEXT_EXT.has(String(m.extension || '').toLowerCase())) return { ...out, content_included: true, encoding: 'utf8', bytes: buf.length, content: buf.toString('utf8') };
      return { ...out, content_included: true, encoding: 'base64', bytes: buf.length, content_base64: buf.toString('base64') };
    });

  // ── comments ───────────────────────────────────────────────────────────────────────────────────────────────────
  add('listComments', 'List the comments of a page (author, text, reply link, dates), or of all pages the account can see. The text of each comment is included by default (up to 25 comments per call).',
    { page_id: S.id('page (optional)'), include_text: { type: 'boolean', description: 'fetch the text of every comment (default true; then count is limited to 25)' }, ...PAGE }, [], async (p) => {
      if (p.include_text !== undefined && typeof p.include_text !== 'boolean') throw bad('include_text must be true or false');
      const withText = p.include_text !== false; const li = lim(p, 25, withText ? 25 : 100);
      const r = normList(await g(['comments'], { 'filter[commentable_id]': p.page_id === undefined ? undefined : v.int(p.page_id, 'page_id'), 'filter[commentable_type]': 'page', count: li.count, offset: li.offset }), li);
      if (withText) {
        for (let i = 0; i < r.items.length; i += 5) {
          await Promise.all(r.items.slice(i, i + 5).map(async (c) => {
            try { const d = (await g(['comments', one(v.int(c.id, 'id'))])).data || {}; c.html = d.html; c.archived = d.archived; c.author = d.created_by; c.reply_count = (d.replies || []).length; } catch (e) { c.text_error = e.message; }
          }));
        }
      }
      return r;
    });
  add('getComment', 'Get one comment with its HTML text, author, dates and replies.', { comment_id: S.id('comment') }, ['comment_id'], async (p) => redact((await g(['comments', id(p, 'comment_id')])).data));

  // ── images ─────────────────────────────────────────────────────────────────────────────────────────────────────
  add('listImages', 'List the images in the gallery the account can see, optionally of one page or one type (gallery, drawio): name, type, page, URL and dates.',
    { page_id: S.id('page (optional)'), type: { type: 'string', enum: ['gallery', 'drawio'], description: 'image type' }, name: S.name, ...PAGE }, [], (p) => list(['image-gallery'], p, {
      filters: { 'filter[uploaded_to]': p.page_id === undefined ? undefined : v.int(p.page_id, 'page_id'), 'filter[type]': p.type === undefined ? undefined : v.enumOf(p.type, 'type', ['gallery', 'drawio']), 'filter[name:like]': nameFilter(p) },
    }));
  add('getImage', 'Get one gallery image: name, type, page, creator, dates and the URLs of its sizes.', { image_id: S.id('image') }, ['image_id'], async (p) => redact((await g(['image-gallery', id(p, 'image_id')])).data));
  add('downloadImage', 'Download the data of a gallery image (size-capped at 1 MB, base64, with its content type) so the agent can look at it.',
    { image_id: S.id('image') }, ['image_id'], async (p) => {
      const i = id(p, 'image_id');
      const meta = (await g(['image-gallery', i])).data || {};
      const out = { id: meta.id, name: meta.name, type: meta.type, uploaded_to: meta.uploaded_to };
      const b = await api.getBinary(path('image-gallery', i, 'data'), { cap: maxInline });
      if (b.base64 === undefined) return { ...out, content_included: false, reason: `larger than ${maxInline} bytes` };
      return { ...out, content_included: true, content_type: b.content_type, bytes: b.bytes, content_base64: b.base64 };
    });

  // ── server ─────────────────────────────────────────────────────────────────────────────────────────────────────
  add('getSystemInfo', 'BookStack server information: version, instance name and base URL.', {}, [], async () => redact((await g(['system'])).data));
  add('countContent', 'Count the shelves, books, chapters, pages, attachments and gallery images the account can see (fast: only the totals are fetched).', {}, [], async () => {
    const kinds = { shelves: 'shelves', books: 'books', chapters: 'chapters', pages: 'pages', attachments: 'attachments', images: 'image-gallery' };
    const out = {};
    for (const [k, route] of Object.entries(kinds)) { const r = await g([route], { count: 1 }); out[k] = r.data && Number.isFinite(r.data.total) ? r.data.total : 0; }
    return out;
  });

  return T;
}

module.exports = { tools, redact, SECRET_KEYS };
