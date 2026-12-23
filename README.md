# BookStack AI Connect 2.0.0

Goldnat **Servio sidecar** for **BookStack** (25.x / 26.x). 32 **read-only** tools: shelves, books (with table of contents and outline),
chapters, pages (HTML + markdown, text export), search in the BookStack syntax (whole wiki, one book, one chapter, by tag), tag names and values,
page revisions and diffs, attachments (small files inline), comments, gallery images, counts and server info. Write / admin tools are in
`bookstack-ai-connect-pro` (separate package, user confirmation needed there).

## Security
- Inbound: OAuth 2 + PKCE (S256), per-tool scope check, per-user rate limit, RFC 7009 revocation — `servio-sidecar-kit` 1.2.0
  (vendored in `src/lib`, do not edit). Binds `127.0.0.1` unless `SERVIO_BIND_HOST` is set — put a TLS reverse proxy in front.
- Upstream: only `GET`, ids validated (positive integers) and encoded, export format / sort / type from lists, query parameters from per-tool
  allow-lists, the final URL is re-parsed and must equal the path that was built (1.x put ids and the format into the path unchecked).
  20 s timeout, 16 MB JSON cap, text exports cut at 256 KB (max 1 MB), attachments / images 1 MB inline, redirects never followed.
  No URL from an agent is ever fetched; a link attachment's address is returned as data and never opened (no SSRF surface).
- Restricted content: BookStack enforces entity permissions for the API token's user — restricted shelves / books / chapters / pages answer 404 and are
  missing from lists, search, exports, comments, attachments, images, revisions and counts (proven by the live QA plan).
- 1.x exposed 13 tools that need admin rights (users, roles, audit log, recycle bin); they answer 403 for a normal service account and are deprecated in the core.

## Service account (least privilege)
Create a dedicated **non-admin** BookStack user with a role that has **"Access system API"**, view permissions for shelves / books / chapters / pages
(and **"View all revisions"** for the revision tools), and create an **API token** for it (Edit Profile → API Tokens). The tools see exactly what this
user sees in BookStack. Restrict content for it with BookStack's own entity permissions.

## Run
```
BOOKSTACK_URL=http://127.0.0.1:6875 BOOKSTACK_TOKEN_ID=… BOOKSTACK_TOKEN_SECRET=… BOOKSTACK_PUBLIC_URL=https://wiki.example.com \
SERVIO_PUBLIC_URL=https://ai.example.com SERVIO_USERS_FILE=/etc/servio/users.json \
node src/index.js            # 127.0.0.1:3180 (PORT to change)
```
Users who may connect an agent: see the kit README (`SERVIO_ADMIN_USER` + `SERVIO_ADMIN_PASSWORD_HASH`, or `SERVIO_USERS_FILE`).
For goldnat: `SERVIO_CLIENTS_FILE` with `https://goldnat.ai/oauth/callback` for client `goldnat`, and
`SERVIO_MANIFEST_REDIRECT_URI=https://goldnat.ai/oauth/callback`. The page `{SERVIO_PUBLIC_URL}/ai-connect/` generates the
ready-to-paste goldnat prompt (kit 1.2.0).

## Tests
`npm test` (unit, fake BookStack). Live QA: `/workspace/platforms/sidecar-instances/qa/plans/bookstack.js` against BookStack 26.12.1
(MariaDB, 5 users, 3 visible + 1 restricted book, 4 restricted entities) — run via `qa/live-qa.js`.
