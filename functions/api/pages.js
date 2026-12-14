/**
 * Public Site Pages API:
 *   GET /api/pages          -> list published custom pages (for nav / link suggestions)
 *   GET /api/pages?path=/.. -> single page override / custom page (draft if admin-authed + ?preview=draft)
 */

import { requireAdminAuth, jsonResponse, errorResponse } from '../lib/admin-auth.js';
import { ensureSitePagesTable, formatSitePageRow, normalizePagePath } from '../lib/pages.js';

export async function onRequestGet({ request, env }) {
  if (!env?.DB) return jsonResponse({ ok: true, pages: [] });
  await ensureSitePagesTable(env.DB);
  const url = new URL(request.url);
  const pathQ = url.searchParams.get('path');
  const slugQ = url.searchParams.get('slug');

  let previewDraft = false;
  if (url.searchParams.get('preview') === 'draft') {
    const auth = await requireAdminAuth(request, env);
    if (auth.ok) previewDraft = true;
  }

  if (pathQ || slugQ) {
    const row = pathQ
      ? await env.DB.prepare('SELECT * FROM site_pages WHERE path = ? LIMIT 1').bind(normalizePagePath(pathQ)).first()
      : await env.DB.prepare('SELECT * FROM site_pages WHERE slug = ? LIMIT 1').bind(String(slugQ).trim()).first();
    if (!row) return errorResponse('page not found', 404);
    if (row.status !== 'published' && !previewDraft) return errorResponse('page not found', 404);
    return jsonResponse({ ok: true, page: formatSitePageRow(row) });
  }

  const res = await env.DB.prepare(
    "SELECT slug, path, title, page_type, status, updated_at FROM site_pages WHERE status = 'published' ORDER BY title ASC LIMIT 200"
  ).all();
  return jsonResponse({ ok: true, pages: (res && res.results) || [] });
}
