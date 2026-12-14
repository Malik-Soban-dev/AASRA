/**
 * Admin Dynamic Pages API:
 *   GET  /api/admin/pages -> list all built-in + custom pages merged with D1 overrides
 *   POST /api/admin/pages -> save / create / reset / delete / set_status
 */

import {
  requireAdminAuth,
  jsonResponse,
  errorResponse,
} from '../../lib/admin-auth.js';
import {
  BUILTIN_BY_SLUG,
  BUILTIN_BY_PATH,
  ensureSitePagesTable,
  formatSitePageRow,
  mergeSitePages,
  normalizePagePath,
  sanitizePagePayload,
  slugifyPageSlug,
} from '../../lib/pages.js';
import { resolveEffectiveStorefrontConfig } from '../../lib/storefront.js';
import { recordAuditEvent } from '../../lib/security.js';

async function loadAllMergedPages(db) {
  await ensureSitePagesTable(db);
  const [pgRes, layRes] = await Promise.all([
    db.prepare('SELECT * FROM site_pages ORDER BY updated_at DESC').all().catch(() => null),
    db.prepare("SELECT id, name, config_json, active_preset, updated_at FROM storefront_layout WHERE id IN ('active', 'draft') OR id LIKE 'preset:%'").all().catch(() => null),
  ]);
  const dbRows = (pgRes && pgRes.results) || [];
  const layRows = (layRes && layRes.results) || [];
  const resolved = layRows.length ? resolveEffectiveStorefrontConfig(layRows, { previewDraft: true }) : null;
  const customCampaignPages = resolved?.config?.custom_pages || [];
  return mergeSitePages(dbRows, customCampaignPages);
}

export async function onRequestGet({ request, env }) {
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  const pages = await loadAllMergedPages(env.DB);
  return jsonResponse({ ok: true, pages });
}

export async function onRequestPost({ request, env }) {
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  await ensureSitePagesTable(env.DB);
  let body;
  try {
    body = await request.json();
  } catch {
    return errorResponse('invalid JSON body', 400);
  }

  const action = String(body.action || 'save').trim();

  if (action === 'reset') {
    const slug = String(body.slug || '').trim();
    if (!slug || !BUILTIN_BY_SLUG.has(slug)) {
      return errorResponse('Only built-in pages can be reset to default', 400);
    }
    await env.DB.prepare('DELETE FROM site_pages WHERE slug = ?').bind(slug).run();
    await recordAuditEvent(env.DB, request, 'page_reset', slug);
    const pages = await loadAllMergedPages(env.DB);
    return jsonResponse({ ok: true, pages });
  }

  if (action === 'delete') {
    const slug = String(body.slug || '').trim();
    if (!slug) return errorResponse('slug required', 400);
    if (BUILTIN_BY_SLUG.has(slug)) {
      return errorResponse('Built-in pages cannot be deleted; use Reset to revert customizations.', 400);
    }
    await env.DB.prepare('DELETE FROM site_pages WHERE slug = ?').bind(slug).run();
    await recordAuditEvent(env.DB, request, 'page_delete', slug);
    const pages = await loadAllMergedPages(env.DB);
    return jsonResponse({ ok: true, pages });
  }

  if (action === 'duplicate') {
    const srcSlug = String(body.slug || '').trim();
    const all = await loadAllMergedPages(env.DB);
    const src = all.find((p) => p.slug === srcSlug);
    if (!src) return errorResponse('Source page not found', 404);
    const baseSlug = slugifyPageSlug(`${src.slug.replace(/^campaign:/, '')}-copy`, 'new-page');
    let newSlug = baseSlug;
    for (let i = 0; i < 20; i++) {
      const cand = i === 0 ? baseSlug : `${baseSlug}-${i + 1}`;
      if (!BUILTIN_BY_SLUG.has(cand) && !all.some((p) => p.slug === cand)) {
        newSlug = cand;
        break;
      }
    }
    const { page, error } = sanitizePagePayload({
      title: `${src.title} (Copy)`,
      slug: newSlug,
      status: 'draft',
      kicker: src.kicker,
      subtitle: src.subtitle,
      hero_img: src.hero_img,
      content_html: src.content_html,
      blocks: src.blocks || [],
      seo_title: src.seo_title ? `${src.seo_title} (Copy)` : '',
      seo_description: src.seo_description,
      seo_keywords: src.seo_keywords,
      og_image: src.og_image,
      noindex: src.noindex,
      show_in_sitemap: src.show_in_sitemap,
    });
    if (error) return errorResponse(error, 400);
    await env.DB.prepare(
      `INSERT INTO site_pages (slug, path, title, page_type, status, kicker, subtitle, hero_img, content_html, blocks_json, seo_title, seo_description, seo_keywords, og_image, noindex, show_in_sitemap, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
    ).bind(
      page.slug, page.path, page.title, page.page_type, page.status,
      page.kicker, page.subtitle, page.hero_img, page.content_html, page.blocks_json,
      page.seo_title, page.seo_description, page.seo_keywords, page.og_image,
      page.noindex, page.show_in_sitemap
    ).run();
    const saved = formatSitePageRow(await env.DB.prepare('SELECT * FROM site_pages WHERE slug = ?').bind(page.slug).first());
    const pages = await loadAllMergedPages(env.DB);
    return jsonResponse({ ok: true, page: saved, pages });
  }

  if (action === 'set_status' || action === 'quick_edit' || action === 'bulk') {
    const ALLOWED_STATUSES = new Set(['published', 'draft', 'trash']);

    async function applyPageStatus(slug, nextStatus) {
      if (!slug || !ALLOWED_STATUSES.has(nextStatus)) return;
      if (slug === 'home' && nextStatus === 'trash') {
        throw new Error('Homepage (/) cannot be moved to Trash.');
      }
      const existingRow = await env.DB.prepare('SELECT * FROM site_pages WHERE slug = ?').bind(slug).first();
      if (existingRow) {
        await env.DB.prepare("UPDATE site_pages SET status = ?, updated_at = datetime('now') WHERE slug = ?").bind(nextStatus, slug).run();
        return;
      }
      const bp = BUILTIN_BY_SLUG.get(slug);
      if (!bp) return;
      await env.DB.prepare(
        `INSERT INTO site_pages (slug, path, title, page_type, status, kicker, subtitle, hero_img, content_html, blocks_json, seo_title, seo_description, seo_keywords, og_image, noindex, show_in_sitemap, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, '', ?, 0, 1, datetime('now'))`
      ).bind(
        bp.slug, normalizePagePath(bp.path), bp.title, bp.page_type, nextStatus,
        bp.kicker || '', bp.subtitle || '', bp.hero_img || '', bp.default_html || '',
        bp.seo_title || '', bp.seo_description || '', bp.hero_img || ''
      ).run();
    }

    if (action === 'set_status') {
      const slug = String(body.slug || '').trim();
      const status = String(body.status || '').trim();
      if (!slug || !ALLOWED_STATUSES.has(status)) return errorResponse('valid slug and status required', 400);
      try {
        await applyPageStatus(slug, status);
      } catch (e) {
        return errorResponse(e.message, 400);
      }
      await recordAuditEvent(env.DB, request, 'page_status', `${slug}:${status}`);
      const pages = await loadAllMergedPages(env.DB);
      return jsonResponse({ ok: true, pages });
    }

    if (action === 'quick_edit') {
      const origSlug = String(body.slug || '').trim();
      if (!origSlug) return errorResponse('slug required', 400);
      const all = await loadAllMergedPages(env.DB);
      const current = all.find((p) => p.slug === origSlug);
      if (!current) return errorResponse('Page not found', 404);
      const nextStatus = ALLOWED_STATUSES.has(body.status) ? body.status : current.status;
      if (origSlug === 'home' && nextStatus === 'trash') {
        return errorResponse('Homepage (/) cannot be moved to Trash.', 400);
      }
      const existingBuiltin = BUILTIN_BY_SLUG.get(origSlug) || null;
      const mergedInput = {
        ...current,
        title: body.title !== undefined ? body.title : current.title,
        slug: !existingBuiltin && body.new_slug ? body.new_slug : origSlug,
        status: nextStatus,
        kicker: body.kicker !== undefined ? body.kicker : current.kicker,
        seo_title: body.seo_title !== undefined ? body.seo_title : current.seo_title,
        noindex: body.noindex !== undefined ? Boolean(body.noindex) : current.noindex,
        show_in_sitemap: body.show_in_sitemap !== undefined ? Boolean(body.show_in_sitemap) : current.show_in_sitemap,
      };
      const { page, error } = sanitizePagePayload(mergedInput, existingBuiltin);
      if (error) return errorResponse(error, 400);

      const clash = await env.DB.prepare('SELECT slug FROM site_pages WHERE path = ?').bind(page.path).first();
      if (clash && clash.slug !== page.slug && clash.slug !== origSlug) {
        return errorResponse(`Another page already uses ${page.path}`, 409);
      }
      if (!existingBuiltin && page.slug !== origSlug) {
        await env.DB.prepare('DELETE FROM site_pages WHERE slug = ?').bind(origSlug).run();
      }
      await env.DB.prepare(
        `INSERT INTO site_pages (slug, path, title, page_type, status, kicker, subtitle, hero_img, content_html, blocks_json, seo_title, seo_description, seo_keywords, og_image, noindex, show_in_sitemap, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(slug) DO UPDATE SET
           path = excluded.path, title = excluded.title, status = excluded.status,
           kicker = excluded.kicker, seo_title = excluded.seo_title,
           noindex = excluded.noindex, show_in_sitemap = excluded.show_in_sitemap,
           updated_at = datetime('now')`
      ).bind(
        page.slug, page.path, page.title, page.page_type, page.status,
        page.kicker, page.subtitle, page.hero_img, page.content_html, page.blocks_json,
        page.seo_title, page.seo_description, page.seo_keywords, page.og_image,
        page.noindex, page.show_in_sitemap
      ).run();
      await recordAuditEvent(env.DB, request, 'page_quick_edit', `${page.slug}:${page.status}`);
      const saved = formatSitePageRow(await env.DB.prepare('SELECT * FROM site_pages WHERE slug = ?').bind(page.slug).first());
      const pages = await loadAllMergedPages(env.DB);
      return jsonResponse({ ok: true, page: saved, pages });
    }

    if (action === 'bulk') {
      const op = String(body.bulk_action || body.op || '').trim();
      const slugs = Array.isArray(body.slugs) ? body.slugs.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 100) : [];
      if (!slugs.length) return errorResponse('Select at least one page', 400);
      for (const s of slugs) {
        if (op === 'publish' || op === 'restore') await applyPageStatus(s, 'published');
        else if (op === 'draft') await applyPageStatus(s, 'draft');
        else if (op === 'trash') {
          if (s !== 'home') await applyPageStatus(s, 'trash');
        } else if (op === 'delete') {
          if (!BUILTIN_BY_SLUG.has(s)) await env.DB.prepare('DELETE FROM site_pages WHERE slug = ?').bind(s).run();
        } else if (op === 'reset') {
          if (BUILTIN_BY_SLUG.has(s)) await env.DB.prepare('DELETE FROM site_pages WHERE slug = ?').bind(s).run();
        }
      }
      await recordAuditEvent(env.DB, request, 'page_bulk', `${op}:${slugs.length}`);
      const pages = await loadAllMergedPages(env.DB);
      return jsonResponse({ ok: true, pages });
    }
  }

  // Save / Create
  const payload = (body.page && typeof body.page === 'object') ? body.page : body;
  const rawSlug = String(payload.slug || '').trim();
  const rawPath = payload.path ? normalizePagePath(payload.path) : '';
  const existingBuiltin = BUILTIN_BY_SLUG.get(rawSlug) || (rawPath ? BUILTIN_BY_PATH.get(rawPath) : null);

  // If renaming an existing custom page slug, remove old row cleanly if slug changed
  const prevSlug = String(payload.original_slug || '').trim();

  const { page, error } = sanitizePagePayload(payload, existingBuiltin);
  if (error) return errorResponse(error, 400);

  // Guard against colliding with a different existing page path
  const clash = await env.DB.prepare('SELECT slug FROM site_pages WHERE path = ?').bind(page.path).first();
  if (clash && clash.slug !== page.slug && clash.slug !== prevSlug) {
    return errorResponse(`Another page already uses ${page.path}`, 409);
  }

  if (!existingBuiltin && prevSlug && prevSlug !== page.slug && !BUILTIN_BY_SLUG.has(prevSlug)) {
    await env.DB.prepare('DELETE FROM site_pages WHERE slug = ?').bind(prevSlug).run();
  }

  await env.DB.prepare(
    `INSERT INTO site_pages (slug, path, title, page_type, status, kicker, subtitle, hero_img, content_html, blocks_json, seo_title, seo_description, seo_keywords, og_image, noindex, show_in_sitemap, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(slug) DO UPDATE SET
       path = excluded.path,
       title = excluded.title,
       page_type = excluded.page_type,
       status = excluded.status,
       kicker = excluded.kicker,
       subtitle = excluded.subtitle,
       hero_img = excluded.hero_img,
       content_html = excluded.content_html,
       blocks_json = excluded.blocks_json,
       seo_title = excluded.seo_title,
       seo_description = excluded.seo_description,
       seo_keywords = excluded.seo_keywords,
       og_image = excluded.og_image,
       noindex = excluded.noindex,
       show_in_sitemap = excluded.show_in_sitemap,
       updated_at = datetime('now')`
  ).bind(
    page.slug, page.path, page.title, page.page_type, page.status,
    page.kicker, page.subtitle, page.hero_img, page.content_html, page.blocks_json,
    page.seo_title, page.seo_description, page.seo_keywords, page.og_image,
    page.noindex, page.show_in_sitemap
  ).run();

  await recordAuditEvent(env.DB, request, 'page_save', `${page.slug}:${page.path}`);
  const saved = formatSitePageRow(await env.DB.prepare('SELECT * FROM site_pages WHERE slug = ?').bind(page.slug).first());
  const pages = await loadAllMergedPages(env.DB);
  return jsonResponse({ ok: true, page: saved, pages });
}
