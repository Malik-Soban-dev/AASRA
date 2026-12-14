/**
 * Shared helpers for AASRA D1 Media Library (uploaded images & videos).
 * Stores binary files in 256 KB chunks inside D1 `media_chunks` so large photos
 * and MP4/WebM videos upload and stream with HTTP 206 Range support without
 * hitting D1 row/statement limits or requiring external buckets.
 */

import { sanitizeString } from './validation.js';

export const MEDIA_CHUNK_SIZE = 262144; // 256 KB
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_VIDEO_BYTES = 25 * 1024 * 1024; // 25 MB
export const MAX_TOTAL_MEDIA_BYTES = 250 * 1024 * 1024; // 250 MB total D1 media quota
export const MAX_RANGE_WINDOW_BYTES = 2 * 1024 * 1024; // 2 MB per open-ended Range slice

export const ALLOWED_MEDIA_MIMES = {
  'image/jpeg': { kind: 'image', ext: 'jpg', maxBytes: MAX_IMAGE_BYTES },
  'image/jpg': { kind: 'image', ext: 'jpg', maxBytes: MAX_IMAGE_BYTES, canonicalMime: 'image/jpeg' },
  'image/png': { kind: 'image', ext: 'png', maxBytes: MAX_IMAGE_BYTES },
  'image/webp': { kind: 'image', ext: 'webp', maxBytes: MAX_IMAGE_BYTES },
  'image/avif': { kind: 'image', ext: 'avif', maxBytes: MAX_IMAGE_BYTES },
  'image/gif': { kind: 'image', ext: 'gif', maxBytes: MAX_IMAGE_BYTES },
  'video/mp4': { kind: 'video', ext: 'mp4', maxBytes: MAX_VIDEO_BYTES },
  'video/webm': { kind: 'video', ext: 'webm', maxBytes: MAX_VIDEO_BYTES },
  'video/quicktime': { kind: 'video', ext: 'mov', maxBytes: MAX_VIDEO_BYTES },
  'video/x-m4v': { kind: 'video', ext: 'm4v', maxBytes: MAX_VIDEO_BYTES, canonicalMime: 'video/mp4' },
};

export const ALLOWED_FOLDERS = new Set(['uploads', 'products', 'campaigns', 'banners']);

export const SITE_LOOKBOOK_MEDIA = [
  { url: '/images/look/banner-runway.jpg', label: 'Runway Banner', cat: 'look' },
  { url: '/images/look/hero-women.jpg', label: 'Women Campaign Hero', cat: 'look' },
  { url: '/images/look/hero-men.jpg', label: 'Men Campaign Hero', cat: 'look' },
  { url: '/images/look/denim-drop-banner.jpg', label: 'Denim Drop Banner', cat: 'look' },
  { url: '/images/look/footwear-women.jpg', label: 'Women Footwear Look', cat: 'look' },
  { url: '/images/look/footwear-men.jpg', label: 'Men Footwear Look', cat: 'look' },
  { url: '/images/garments/w-dress-clay.jpg', label: 'Women Dress Clay', cat: 'garment' },
  { url: '/images/garments/w-kurta-ivory.jpg', label: 'Women Kurta Ivory', cat: 'garment' },
  { url: '/images/garments/w-coat-sand.jpg', label: 'Women Coat Sand', cat: 'garment' },
  { url: '/images/garments/w-cardigan-olive.jpg', label: 'Women Cardigan Olive', cat: 'garment' },
  { url: '/images/garments/w-denim-wide-indigo.jpg', label: 'Women Wide Indigo Denim', cat: 'garment' },
  { url: '/images/garments/w-denim-barrel-stone.jpg', label: 'Women Barrel Stone Denim', cat: 'garment' },
  { url: '/images/garments/w-denim-straight-black.jpg', label: 'Women Straight Black Denim', cat: 'garment' },
  { url: '/images/garments/w-footwear-mule-tan.jpg', label: 'Women Mule Tan', cat: 'garment' },
  { url: '/images/garments/w-footwear-boot-black.jpg', label: 'Women Boot Black', cat: 'garment' },
  { url: '/images/garments/w-footwear-sneaker-oat.jpg', label: 'Women Sneaker Oat', cat: 'garment' },
  { url: '/images/garments/m-shirt-slate.jpg', label: 'Men Shirt Slate', cat: 'garment' },
  { url: '/images/garments/m-kurta-indigo.jpg', label: 'Men Kurta Indigo', cat: 'garment' },
  { url: '/images/garments/m-crew-charcoal.jpg', label: 'Men Crew Charcoal', cat: 'garment' },
  { url: '/images/garments/m-denim-overshirt-indigo.jpg', label: 'Men Indigo Overshirt', cat: 'garment' },
  { url: '/images/garments/m-denim-relaxed-mid.jpg', label: 'Men Relaxed Denim', cat: 'garment' },
  { url: '/images/garments/m-denim-slim-black.jpg', label: 'Men Slim Black Denim', cat: 'garment' },
  { url: '/images/garments/m-footwear-derby-brown.jpg', label: 'Men Derby Brown', cat: 'garment' },
  { url: '/images/garments/m-footwear-loafer-navy.jpg', label: 'Men Loafer Navy', cat: 'garment' },
  { url: '/images/garments/m-footwear-sneaker-stone.jpg', label: 'Men Sneaker Stone', cat: 'garment' },
];

export async function ensureMediaTables(db) {
  if (!db) return;
  try {
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS media_files (
        id TEXT PRIMARY KEY,
        filename TEXT NOT NULL,
        title TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'image',
        mime_type TEXT NOT NULL,
        ext TEXT NOT NULL,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        chunk_size INTEGER NOT NULL DEFAULT 262144,
        chunk_count INTEGER NOT NULL DEFAULT 1,
        folder TEXT NOT NULL DEFAULT 'uploads',
        alt_text TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'ready',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    try {
      await db.prepare("ALTER TABLE media_files ADD COLUMN alt_text TEXT NOT NULL DEFAULT ''").run();
    } catch {}
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS media_chunks (
        media_id TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        data BLOB NOT NULL,
        PRIMARY KEY (media_id, chunk_index)
      )`
    ).run();
  } catch (err) {
    console.warn('[MEDIA] ensureMediaTables failed:', err && err.message ? err.message : err);
  }
}

export function normalizeMediaMeta(mimeRaw, filenameRaw = '') {
  const mimeLower = String(mimeRaw || '').split(';')[0].trim().toLowerCase();
  let spec = ALLOWED_MEDIA_MIMES[mimeLower];
  if (!spec && filenameRaw) {
    const extMatch = String(filenameRaw).toLowerCase().match(/\.([a-z0-9]+)$/);
    const ext = extMatch ? extMatch[1] : '';
    const extMap = {
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      png: 'image/png',
      webp: 'image/webp',
      avif: 'image/avif',
      gif: 'image/gif',
      mp4: 'video/mp4',
      m4v: 'video/x-m4v',
      webm: 'video/webm',
      mov: 'video/quicktime',
    };
    const inferred = extMap[ext];
    if (inferred) {
      spec = ALLOWED_MEDIA_MIMES[inferred];
      return {
        mimeType: spec.canonicalMime || inferred,
        kind: spec.kind,
        ext: spec.ext,
        maxBytes: spec.maxBytes,
      };
    }
  }
  if (!spec) return null;
  return {
    mimeType: spec.canonicalMime || mimeLower,
    kind: spec.kind,
    ext: spec.ext,
    maxBytes: spec.maxBytes,
  };
}

export function cleanMediaTitle(raw, fallback = 'Untitled Media') {
  const s = sanitizeString(String(raw || '').replace(/\.[^/.]+$/, ''), 120).trim();
  return s || fallback;
}

export function cleanMediaFolder(raw) {
  const f = String(raw || '').trim().toLowerCase();
  return ALLOWED_FOLDERS.has(f) ? f : 'uploads';
}

export function extractMediaId(fileParam) {
  const raw = String(fileParam || '').trim().split('.')[0];
  return /^med_[a-z0-9_]{6,48}$/i.test(raw) ? raw : '';
}

export function mediaPublicUrl(row) {
  return `/api/media/${row.id}.${row.ext || 'bin'}`;
}

export function toUint8Array(raw) {
  if (!raw) return new Uint8Array(0);
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  if (Array.isArray(raw)) return new Uint8Array(raw);
  return new Uint8Array(0);
}

/**
 * Verifies the actual binary header (magic bytes) of chunk 0 matches the expected extension
 * so disguised HTML/JS/executable payloads cannot be uploaded as images or videos.
 */
export function verifyMediaMagicBytes(ext, bytes) {
  const b = toUint8Array(bytes);
  if (b.byteLength < 8) return false;
  const e = String(ext || '').toLowerCase();
  const ascii = (start, len) => {
    let s = '';
    for (let i = start; i < start + len && i < b.byteLength; i++) s += String.fromCharCode(b[i]);
    return s;
  };
  if (e === 'jpg' || e === 'jpeg') {
    return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  }
  if (e === 'png') {
    return b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
      b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a;
  }
  if (e === 'gif') {
    const hdr = ascii(0, 6);
    return hdr === 'GIF87a' || hdr === 'GIF89a';
  }
  if (e === 'webp') {
    return b.byteLength >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP';
  }
  if (e === 'avif' || e === 'mp4' || e === 'm4v' || e === 'mov') {
    const box = ascii(4, 4);
    if (e === 'mov') return ['ftyp', 'moov', 'mdat', 'wide', 'free'].includes(box);
    return box === 'ftyp';
  }
  if (e === 'webm') {
    return b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
  }
  return false;
}

export function parseByteRange(rangeHeader, totalSize) {
  if (!rangeHeader || !Number.isFinite(totalSize) || totalSize <= 0) return null;
  const m = String(rangeHeader).trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!m) return { invalid: true };
  const [, startStr, endStr] = m;
  if (startStr === '' && endStr === '') return { invalid: true };

  let start;
  let end;
  if (startStr === '') {
    const suffix = Number(endStr);
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    if (!Number.isFinite(start) || start < 0 || start >= totalSize) return { invalid: true };
    if (endStr === '') {
      end = totalSize > MAX_RANGE_WINDOW_BYTES
        ? Math.min(totalSize - 1, start + MAX_RANGE_WINDOW_BYTES - 1)
        : totalSize - 1;
    } else {
      end = Math.min(totalSize - 1, Number(endStr));
      if (!Number.isFinite(end) || end < start) return { invalid: true };
    }
  }
  return { start, end, length: end - start + 1 };
}

export function cleanMediaAltText(raw) {
  return sanitizeString(String(raw ?? ''), 300).trim();
}

