'use strict';
/**
 * BookStack AI Connect — Servio sidecar for BookStack (v25+ / 26.x).
 *
 * 2.0.0 is a rewrite (Deep Research round 437, 2026-12-23). 1.x had no inbound auth (anyone who reached the port could call tools with the
 * service token), listened on 0.0.0.0, put ids and the export format into the upstream path unchecked, forwarded `filter` objects as given and
 * exposed 13 tools that need admin rights in BookStack. Now:
 *   - inbound: OAuth 2 + PKCE, scope check, per-user rate limit, 127.0.0.1 bind (servio-sidecar-kit, vendored in src/lib);
 *   - upstream: src/services/bookstackApi.js — ids validated + encoded, final URL re-checked, timeouts, size caps, GET only;
 *   - core = 32 READ tools (src/tools.js) that work for a normal (non-admin) service account. Write / admin tools: bookstack-ai-connect-pro.
 * Run: BOOKSTACK_URL=… BOOKSTACK_TOKEN_ID=… BOOKSTACK_TOKEN_SECRET=… SERVIO_PUBLIC_URL=https://… SERVIO_USERS_FILE=… node src/index.js
 *      (listens on 127.0.0.1:${PORT:-3180})
 */
const express = require('express');
const { createServio, listen } = require('./lib/servio-sidecar-kit');
const { createClient } = require('./services/bookstackApi');
const { tools } = require('./tools');

const PORT = 3180;

function createApp(opts = {}) {
  const api = opts.api || createClient(opts.upstreamEnv || process.env);
  const list = tools(api);
  const servio = createServio({
    slug: 'bookstack-ai-connect',
    name: 'BookStack AI Connect',
    version: require('../package.json').version,
    description: 'BookStack wiki (shelves, books, chapters, pages, search, tags, revisions, attachments, comments, images) as read-only Servio tools',
    tools: list,
    port: PORT,
    env: opts.env,
    dataDir: opts.dataDir,
    users: opts.users,
    clients: opts.clients,
    execute: async (tool, params) => tool.handler(params || {}),
  });
  return servio.mount(express(), express);
}

if (require.main === module) {
  listen(createApp(), { port: Number(process.env.PORT || PORT), label: 'BookStack AI Connect' });
}

module.exports = { createApp };
