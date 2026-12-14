/**
 * Admin Media Library API:
 *   GET    /api/admin/media -> returns uploaded media (D1), product images, and built-in site assets
 *   POST   /api/admin/media -> chunked upload (`init` -> `chunk` -> `complete`), `rename`, `delete`
 *   DELETE /api/admin/media?id=... -> deletes uploaded media + chunks
 */

import {
  requireAdminAuth,
  jsonResponse,
  errorResponse,
} from '../../lib/admin-auth.js';
import { syncCatalogFromDb } from '../../lib/pricing.js';
import {
  MAX_TOTAL_MEDIA_BYTES,
  MEDIA_CHUNK_SIZE,
  SITE_LOOKBOOK_MEDIA,
  cleanMediaFolder,
  cleanMediaTitle,
  cleanMediaAltText,
  ensureMediaTables,
  mediaPublicUrl,
  normalizeMediaMeta,
  verifyMediaMagicBytes,
} from '../../lib/media.js';
import { recordAuditEvent } from '../../lib/security.js';

function newMediaId() {
  const bytes = new Uint8Array(5);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `med_${Date.now().toString(36)}_${hex}`;
}

export async function onRequestGet({ request, env }) {
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  await ensureMediaTables(env.DB);
  let uploaded = [];
  try {
    const res = await env.DB.prepare(
      "SELECT id, filename, title, COALESCE(alt_text, '') AS alt_text, kind, mime_type, ext, size_bytes, folder, created_at FROM media_files WHERE status = 'ready' ORDER BY created_at DESC LIMIT 500"
    ).all();
    uploaded = (res && res.results ? res.results : []).map((row) => ({
      id: row.id,
      filename: row.filename,
      title: row.title,
      alt_text: row.alt_text || '',
      kind: row.kind,
      mime_type: row.mime_type,
      ext: row.ext,
      size_bytes: Number(row.size_bytes) || 0,
      folder: row.folder || 'uploads',
      url: mediaPublicUrl(row),
      created_at: row.created_at,
      source: 'uploaded',
    }));
  } catch (err) {
    console.warn('[ADMIN_MEDIA] list failed:', err && err.message ? err.message : err);
  }

  // Extract all product images from live merged catalog (base + D1 overrides)
  const productMedia = [];
  const seenProdUrl = new Set();
  try {
    const catalog = await syncCatalogFromDb(env.DB);
    for (const p of (catalog.products || [])) {
      if (p.deleted_at) continue;
      const urls = new Set();
      (p.images || []).forEach((u) => { if (u) urls.add(u); });
      (p.colors || []).forEach((c) => {
        if (c && c.image) urls.add(c.image);
        (c && c.images || []).forEach((u) => { if (u) urls.add(u); });
      });
      for (const u of urls) {
        if (!u || seenProdUrl.has(`${p.id}:${u}`)) continue;
        seenProdUrl.add(`${p.id}:${u}`);
        productMedia.push({
          url: u,
          title: p.name,
          product_id: p.id,
          category: p.category,
          gender: p.gender,
          kind: /\.(mp4|webm|mov|m4v)(\?|$)/i.test(u) ? 'video' : 'image',
          source: 'product',
        });
      }
    }
  } catch (err) {
    console.warn('[ADMIN_MEDIA] product extraction failed:', err && err.message ? err.message : err);
  }

  // Collect exact Media Library usage + D1 database size & table row counts
  const mediaQuotaBytes = Number(env.MEDIA_MAX_TOTAL_BYTES) > 0 ? Number(env.MEDIA_MAX_TOTAL_BYTES) : MAX_TOTAL_MEDIA_BYTES;
  const dbLimitBytes = Number(env.D1_MAX_BYTES) > 0 ? Number(env.D1_MAX_BYTES) : 500 * 1024 * 1024;
  let mediaUsedBytes = uploaded.reduce((sum, item) => sum + (Number(item.size_bytes) || 0), 0);
  try {
    const sumRow = await env.DB.prepare("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM media_files WHERE status = 'ready'").first();
    if (sumRow && Number.isFinite(Number(sumRow.total))) {
      mediaUsedBytes = Number(sumRow.total);
    }
  } catch {}

  let dbUsedBytes = null;
  let dbSizeExact = false;
  try {
    const pcRow = await env.DB.prepare('PRAGMA page_count').first();
    const psRow = await env.DB.prepare('PRAGMA page_size').first();
    const pc = Number(pcRow && (pcRow.page_count ?? Object.values(pcRow)[0]));
    const ps = Number(psRow && (psRow.page_size ?? Object.values(psRow)[0]));
    if (Number.isFinite(pc) && Number.isFinite(ps) && pc > 0 && ps > 0) {
      dbUsedBytes = pc * ps;
      dbSizeExact = true;
    }
  } catch {}

  const tableCounts = { orders: 0, products: 0, categories: 0, layouts: 0, subscribers: 0 };
  const countTable = async (key, sql) => {
    try {
      const r = await env.DB.prepare(sql).first();
      if (r && Number.isFinite(Number(r.cnt))) tableCounts[key] = Number(r.cnt);
    } catch {}
  };
  await Promise.all([
    countTable('orders', 'SELECT COUNT(*) AS cnt FROM orders'),
    countTable('products', 'SELECT COUNT(*) AS cnt FROM catalog_products'),
    countTable('categories', 'SELECT COUNT(*) AS cnt FROM catalog_categories'),
    countTable('layouts', 'SELECT COUNT(*) AS cnt FROM storefront_layout'),
    countTable('subscribers', 'SELECT COUNT(*) AS cnt FROM newsletter_subscribers'),
  ]);

  if (dbUsedBytes === null) {
    // Fallback estimate if PRAGMA is unavailable in the runtime
    let chunkBytes = mediaUsedBytes;
    try {
      const cRow = await env.DB.prepare('SELECT COALESCE(SUM(LENGTH(data)), 0) AS total FROM media_chunks').first();
      if (cRow && Number.isFinite(Number(cRow.total))) chunkBytes = Math.max(mediaUsedBytes, Number(cRow.total));
    } catch {}
    const metadataFootprint =
      tableCounts.orders * 2048 +
      tableCounts.products * 2048 +
      tableCounts.categories * 512 +
      tableCounts.layouts * 8192 +
      tableCounts.subscribers * 256 +
      uploaded.length * 512;
    dbUsedBytes = chunkBytes + metadataFootprint;
  }

  return jsonResponse({
    ok: true,
    uploaded,
    product_media: productMedia,
    site_assets: SITE_LOOKBOOK_MEDIA.map((m) => ({
      url: m.url,
      title: m.label,
      cat: m.cat,
      kind: 'image',
      source: 'site',
    })),
    storage: {
      media_used_bytes: mediaUsedBytes,
      media_quota_bytes: mediaQuotaBytes,
      media_count: uploaded.length,
      db_used_bytes: dbUsedBytes,
      db_limit_bytes: dbLimitBytes,
      db_size_exact: dbSizeExact,
      counts: tableCounts,
    },
  });
}

export async function onRequestPost({ request, env }) {
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  await ensureMediaTables(env.DB);
  const url = new URL(request.url);
  const contentType = (request.headers.get('Content-Type') || '').toLowerCase();

  // Binary chunk upload: POST /api/admin/media?action=chunk&id=med_...&index=0
  if (url.searchParams.get('action') === 'chunk' || contentType.includes('application/octet-stream')) {
    const id = String(url.searchParams.get('id') || '').trim();
    const idx = Number(url.searchParams.get('index'));
    if (!/^med_[a-z0-9_]{6,48}$/i.test(id) || !Number.isInteger(idx) || idx < 0 || idx > 500) {
      return errorResponse('invalid media id or chunk index', 400);
    }
    const meta = await env.DB.prepare(
      'SELECT id, ext, chunk_count FROM media_files WHERE id = ?'
    ).bind(id).first();
    if (!meta) return errorResponse('upload session not found', 404);
    if (idx >= Number(meta.chunk_count)) return errorResponse('chunk index out of range', 400);

    const buf = await request.arrayBuffer();
    if (!buf || buf.byteLength === 0 || buf.byteLength > 524288) {
      return errorResponse('invalid chunk payload size', 400);
    }
    const bytes = new Uint8Array(buf);
    if (idx === 0 && !verifyMediaMagicBytes(meta.ext, bytes)) {
      await env.DB.prepare('DELETE FROM media_chunks WHERE media_id = ?').bind(id).run().catch(() => {});
      await env.DB.prepare('DELETE FROM media_files WHERE id = ?').bind(id).run().catch(() => {});
      await recordAuditEvent(env.DB, request, 'media_rejected_magic', `${id}.${meta.ext}`);
      return errorResponse('invalid file signature: contents do not match file type', 400, 'invalid_file_signature');
    }
    await env.DB.prepare(
      'INSERT OR REPLACE INTO media_chunks (media_id, chunk_index, data) VALUES (?, ?, ?)'
    ).bind(id, idx, bytes).run();

    return jsonResponse({ ok: true, id, index: idx, bytes: bytes.byteLength });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return errorResponse('invalid JSON body', 400);
  }

  const action = String(body.action || '').trim();

  if (action === 'init') {
    const filename = String(body.filename || 'upload').trim().slice(0, 140);
    const meta = normalizeMediaMeta(body.mime_type, filename);
    if (!meta) {
      return errorResponse('Unsupported file type. Allowed: JPG, PNG, WebP, AVIF, GIF, MP4, WebM, MOV.', 400);
    }
    const sizeBytes = Number(body.size_bytes);
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > meta.maxBytes) {
      const mbLimit = Math.round(meta.maxBytes / (1024 * 1024));
      return errorResponse(`File too large. Max ${mbLimit} MB for ${meta.kind}s.`, 400);
    }

    const quotaLimit = Number(env.MEDIA_MAX_TOTAL_BYTES) > 0 ? Number(env.MEDIA_MAX_TOTAL_BYTES) : MAX_TOTAL_MEDIA_BYTES;
    const usedRow = await env.DB.prepare(
      "SELECT COALESCE(SUM(size_bytes), 0) AS total FROM media_files WHERE status = 'ready'"
    ).first().catch(() => ({ total: 0 }));
    if ((Number(usedRow?.total) || 0) + sizeBytes > quotaLimit) {
      return errorResponse('Media library storage quota exceeded. Delete unused uploads first.', 413, 'media_quota_exceeded');
    }

    const chunkSize = MEDIA_CHUNK_SIZE;
    const chunkCount = Math.max(1, Math.ceil(sizeBytes / chunkSize));
    const id = newMediaId();
    const title = cleanMediaTitle(body.title || filename, 'Media Asset');
    const folder = cleanMediaFolder(body.folder);
    const altText = cleanMediaAltText(body.alt_text || '');

    await env.DB.prepare(
      `INSERT INTO media_files (id, filename, title, kind, mime_type, ext, size_bytes, chunk_size, chunk_count, folder, alt_text, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploading', datetime('now'))`
    ).bind(id, filename, title, meta.kind, meta.mimeType, meta.ext, Math.round(sizeBytes), chunkSize, chunkCount, folder, altText).run();

    return jsonResponse({
      ok: true,
      id,
      url: mediaPublicUrl({ id, ext: meta.ext }),
      chunk_size: chunkSize,
      chunk_count: chunkCount,
      kind: meta.kind,
      alt_text: altText,
    });
  }

  if (action === 'complete') {
    const id = String(body.id || '').trim();
    const row = await env.DB.prepare('SELECT * FROM media_files WHERE id = ?').bind(id).first();
    if (!row) return errorResponse('media item not found', 404);

    const cnt = await env.DB.prepare(
      'SELECT COUNT(*) AS c FROM media_chunks WHERE media_id = ?'
    ).bind(id).first();
    if (!cnt || Number(cnt.c) < Number(row.chunk_count)) {
      return errorResponse('upload incomplete; missing chunks', 400);
    }

    await env.DB.prepare("UPDATE media_files SET status = 'ready' WHERE id = ?").bind(id).run();
    await recordAuditEvent(env.DB, request, 'media_upload', `${id}.${row.ext} (${row.size_bytes}B)`);
    return jsonResponse({
      ok: true,
      item: {
        id: row.id,
        filename: row.filename,
        title: row.title,
        alt_text: row.alt_text || '',
        kind: row.kind,
        mime_type: row.mime_type,
        ext: row.ext,
        size_bytes: Number(row.size_bytes) || 0,
        folder: row.folder,
        url: mediaPublicUrl(row),
        created_at: row.created_at,
        source: 'uploaded',
      },
    });
  }

  if (action === 'rename' || action === 'update') {
    const id = String(body.id || '').trim();
    if (!id) return errorResponse('media id required', 400);
    const title = cleanMediaTitle(body.title, '');
    const hasAlt = Object.prototype.hasOwnProperty.call(body, 'alt_text');
    const altText = hasAlt ? cleanMediaAltText(body.alt_text) : null;
    const folder = body.folder ? cleanMediaFolder(body.folder) : null;

    const sets = [];
    const vals = [];
    if (title) { sets.push('title = ?'); vals.push(title); }
    if (hasAlt) { sets.push('alt_text = ?'); vals.push(altText); }
    if (folder) { sets.push('folder = ?'); vals.push(folder); }
    if (!sets.length) return errorResponse('nothing to update (title, alt_text, or folder required)', 400);
    vals.push(id);
    await env.DB.prepare(`UPDATE media_files SET ${sets.join(', ')} WHERE id = ?`).bind(...vals).run();
    return jsonResponse({ ok: true, id, title: title || undefined, alt_text: hasAlt ? altText : undefined });
  }

  if (action === 'delete') {
    const id = String(body.id || '').trim();
    if (!id) return errorResponse('media id required', 400);
    await env.DB.prepare('DELETE FROM media_chunks WHERE media_id = ?').bind(id).run();
    await env.DB.prepare('DELETE FROM media_files WHERE id = ?').bind(id).run();
    await recordAuditEvent(env.DB, request, 'media_delete', id);
    return jsonResponse({ ok: true });
  }

  return errorResponse('unknown action', 400);
}

export async function onRequestDelete({ request, env }) {
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  await ensureMediaTables(env.DB);
  const id = String(new URL(request.url).searchParams.get('id') || '').trim();
  if (!id) return errorResponse('media id required', 400);
  await env.DB.prepare('DELETE FROM media_chunks WHERE media_id = ?').bind(id).run();
  await env.DB.prepare('DELETE FROM media_files WHERE id = ?').bind(id).run();
  await recordAuditEvent(env.DB, request, 'media_delete', id);
  return jsonResponse({ ok: true });
}
