/**
 * Admin Blog Posts API:
 *   GET  /api/admin/posts         -> list all posts (or ?id=... / ?status=...)
 *   POST /api/admin/posts         -> create / update / set_status / delete
 */

import {
  requireAdminAuth,
  jsonResponse,
  errorResponse,
} from '../../lib/admin-auth.js';
import { sanitizeString } from '../../lib/validation.js';
import {
  ALLOWED_POST_STATUSES,
  cleanSafeUrl,
  ensureBlogTables,
  formatPostRow,
  normalizeInlineImages,
  normalizeTags,
  sanitizePostHtml,
  slugifyPost,
  stripHtmlToText,
} from '../../lib/posts.js';
import { recordAuditEvent } from '../../lib/security.js';

function newPostId() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `post_${Date.now().toString(36)}_${hex}`;
}

async function resolveUniqueSlug(db, baseSlug, excludeId = '') {
  const clean = slugifyPost(baseSlug, 'story');
  let candidate = clean;
  for (let i = 0; i < 20; i++) {
    const row = await db.prepare('SELECT id FROM blog_posts WHERE slug = ?').bind(candidate).first();
    if (!row || (excludeId && row.id === excludeId)) return candidate;
    candidate = `${clean}-${i + 2}`;
  }
  return `${clean}-${Date.now().toString(36)}`;
}

export async function onRequestGet({ request, env }) {
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  await ensureBlogTables(env.DB);
  const url = new URL(request.url);
  const id = (url.searchParams.get('id') || '').trim();

  if (id) {
    const row = await env.DB.prepare('SELECT * FROM blog_posts WHERE id = ?').bind(id).first();
    if (!row) return errorResponse('post not found', 404);
    return jsonResponse({ ok: true, post: formatPostRow(row) });
  }

  const res = await env.DB.prepare(
    'SELECT * FROM blog_posts ORDER BY updated_at DESC, created_at DESC LIMIT 300'
  ).all();
  const posts = (res && res.results ? res.results : []).map(formatPostRow);
  return jsonResponse({ ok: true, posts });
}

export async function onRequestPost({ request, env }) {
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  await ensureBlogTables(env.DB);
  let body;
  try {
    body = await request.json();
  } catch {
    return errorResponse('invalid JSON body', 400);
  }

  const action = String(body.action || 'save').trim();

  if (action === 'delete') {
    const id = String(body.id || '').trim();
    if (!id) return errorResponse('id required', 400);
    await env.DB.prepare('DELETE FROM blog_posts WHERE id = ?').bind(id).run();
    await recordAuditEvent(env.DB, request, 'post_delete', id);
    return jsonResponse({ ok: true, id });
  }

  if (action === 'set_status') {
    const id = String(body.id || '').trim();
    const status = String(body.status || '').trim();
    if (!id || !ALLOWED_POST_STATUSES.has(status)) {
      return errorResponse('valid id and status required', 400);
    }
    const existing = await env.DB.prepare('SELECT * FROM blog_posts WHERE id = ?').bind(id).first();
    if (!existing) return errorResponse('post not found', 404);
    const pubAt = status === 'published'
      ? (existing.published_at || new Date().toISOString())
      : existing.published_at;
    await env.DB.prepare(
      "UPDATE blog_posts SET status = ?, published_at = ?, updated_at = datetime('now') WHERE id = ?"
    ).bind(status, pubAt, id).run();
    const updated = await env.DB.prepare('SELECT * FROM blog_posts WHERE id = ?').bind(id).first();
    return jsonResponse({ ok: true, post: formatPostRow(updated) });
  }

  if (action === 'quick_edit') {
    const id = String(body.id || '').trim();
    const existing = id ? await env.DB.prepare('SELECT * FROM blog_posts WHERE id = ?').bind(id).first() : null;
    if (!existing) return errorResponse('post not found', 404);
    const title = sanitizeString(String(body.title !== undefined ? body.title : existing.title), 200);
    if (!title) return errorResponse('Post title is required.', 400);
    const slug = await resolveUniqueSlug(env.DB, body.slug || title, id);
    const category = sanitizeString(String(body.category !== undefined ? body.category : existing.category), 60) || 'Journal';
    const author = sanitizeString(String(body.author !== undefined ? body.author : existing.author), 80) || 'AASRA Editorial';
    const status = ALLOWED_POST_STATUSES.has(String(body.status || '')) ? String(body.status) : existing.status;
    const pubAt = status === 'published' ? (existing.published_at || new Date().toISOString()) : existing.published_at;
    await env.DB.prepare(
      "UPDATE blog_posts SET title = ?, slug = ?, category = ?, author = ?, status = ?, published_at = ?, updated_at = datetime('now') WHERE id = ?"
    ).bind(title, slug, category, author, status, pubAt, id).run();
    const updated = await env.DB.prepare('SELECT * FROM blog_posts WHERE id = ?').bind(id).first();
    return jsonResponse({ ok: true, post: formatPostRow(updated) });
  }

  if (action === 'duplicate') {
    const id = String(body.id || '').trim();
    const src = id ? await env.DB.prepare('SELECT * FROM blog_posts WHERE id = ?').bind(id).first() : null;
    if (!src) return errorResponse('post not found', 404);
    const newId = newPostId();
    const newSlug = await resolveUniqueSlug(env.DB, `${src.slug}-copy`);
    await env.DB.prepare(
      `INSERT INTO blog_posts (
        id, slug, title, excerpt, content_html, featured_image, featured_alt, inline_images_json,
        category, tags_json, author, status, seo_title, seo_description, focus_keyword, canonical_url, og_image, published_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, '', datetime('now'), datetime('now'))`
    ).bind(
      newId, newSlug, `${src.title} (Copy)`, src.excerpt, src.content_html,
      src.featured_image, src.featured_alt, src.inline_images_json,
      src.category, src.tags_json, src.author,
      src.seo_title, src.seo_description, src.focus_keyword, src.canonical_url, src.og_image
    ).run();
    const created = await env.DB.prepare('SELECT * FROM blog_posts WHERE id = ?').bind(newId).first();
    return jsonResponse({ ok: true, post: formatPostRow(created) });
  }

  if (action === 'bulk') {
    const op = String(body.bulk_action || body.op || '').trim();
    const ids = Array.isArray(body.ids) ? body.ids.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 100) : [];
    if (!ids.length) return errorResponse('Select at least one post', 400);
    for (const pid of ids) {
      if (op === 'delete') {
        await env.DB.prepare('DELETE FROM blog_posts WHERE id = ?').bind(pid).run();
      } else {
        const nextSt = op === 'publish' || op === 'restore' ? 'published' : (op === 'draft' ? 'draft' : (op === 'trash' ? 'trash' : ''));
        if (nextSt) {
          await env.DB.prepare(
            "UPDATE blog_posts SET status = ?, published_at = CASE WHEN ? = 'published' AND (published_at IS NULL OR published_at = '') THEN datetime('now') ELSE published_at END, updated_at = datetime('now') WHERE id = ?"
          ).bind(nextSt, nextSt, pid).run();
        }
      }
    }
    await recordAuditEvent(env.DB, request, 'post_bulk', `${op}:${ids.length}`);
    return jsonResponse({ ok: true });
  }

  const idRaw = String(body.id || '').trim();
  const existing = idRaw
    ? await env.DB.prepare('SELECT * FROM blog_posts WHERE id = ?').bind(idRaw).first()
    : null;
  const id = existing ? existing.id : (idRaw || newPostId());

  const title = sanitizeString(String(body.title || ''), 200);
  if (!title) return errorResponse('Post title is required.', 400);

  const slug = await resolveUniqueSlug(env.DB, body.slug || title, existing ? existing.id : '');
  const contentHtml = sanitizePostHtml(body.content_html || '');
  const plainText = stripHtmlToText(contentHtml);
  const excerptInput = sanitizeString(String(body.excerpt || ''), 500);
  const excerpt = excerptInput || (plainText ? plainText.slice(0, 200) + (plainText.length > 200 ? '…' : '') : '');

  const featuredImage = cleanSafeUrl(body.featured_image || '');
  const featuredAlt = sanitizeString(String(body.featured_alt || ''), 300);
  const inlineImages = normalizeInlineImages(body.inline_images);
  const category = sanitizeString(String(body.category || 'Journal'), 60) || 'Journal';
  const tags = normalizeTags(body.tags);
  const author = sanitizeString(String(body.author || 'AASRA Editorial'), 80) || 'AASRA Editorial';
  const status = ALLOWED_POST_STATUSES.has(String(body.status || '')) ? String(body.status) : 'draft';

  const seoTitle = sanitizeString(String(body.seo_title || ''), 160);
  const seoDescription = sanitizeString(String(body.seo_description || ''), 320);
  const focusKeyword = sanitizeString(String(body.focus_keyword || ''), 120);
  const canonicalUrl = cleanSafeUrl(body.canonical_url || '');
  const ogImage = cleanSafeUrl(body.og_image || '') || featuredImage;

  let publishedAt = sanitizeString(String(body.published_at || ''), 40);
  if (status === 'published' && !publishedAt) {
    publishedAt = existing?.published_at || new Date().toISOString();
  }

  if (existing) {
    await env.DB.prepare(
      `UPDATE blog_posts SET
        slug = ?, title = ?, excerpt = ?, content_html = ?,
        featured_image = ?, featured_alt = ?, inline_images_json = ?,
        category = ?, tags_json = ?, author = ?, status = ?,
        seo_title = ?, seo_description = ?, focus_keyword = ?,
        canonical_url = ?, og_image = ?, published_at = ?,
        updated_at = datetime('now')
       WHERE id = ?`
    ).bind(
      slug, title, excerpt, contentHtml,
      featuredImage, featuredAlt, JSON.stringify(inlineImages),
      category, JSON.stringify(tags), author, status,
      seoTitle, seoDescription, focusKeyword,
      canonicalUrl, ogImage, publishedAt, id
    ).run();
  } else {
    await env.DB.prepare(
      `INSERT INTO blog_posts (
        id, slug, title, excerpt, content_html,
        featured_image, featured_alt, inline_images_json,
        category, tags_json, author, status,
        seo_title, seo_description, focus_keyword,
        canonical_url, og_image, published_at,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
    ).bind(
      id, slug, title, excerpt, contentHtml,
      featuredImage, featuredAlt, JSON.stringify(inlineImages),
      category, JSON.stringify(tags), author, status,
      seoTitle, seoDescription, focusKeyword,
      canonicalUrl, ogImage, publishedAt
    ).run();
  }

  await recordAuditEvent(env.DB, request, 'post_save', `${slug} (${status})`);
  const saved = await env.DB.prepare('SELECT * FROM blog_posts WHERE id = ?').bind(id).first();
  return jsonResponse({ ok: true, post: formatPostRow(saved) });
}
