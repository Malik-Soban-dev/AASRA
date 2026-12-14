/**
 * Shared helpers for AASRA Blog / Journal Posts (WordPress-style CMS in /admin).
 */

import { sanitizeString } from './validation.js';

export const ALLOWED_POST_STATUSES = new Set(['draft', 'published', 'trash']);

export const DEFAULT_POST_CATEGORIES = [
  'Craft & Loom',
  'Care Guide',
  'Seasonal Journal',
  'Style Notes',
  'Behind the Brand',
  'Journal',
];

export async function ensureBlogTables(db) {
  if (!db) return;
  try {
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS blog_posts (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        excerpt TEXT NOT NULL DEFAULT '',
        content_html TEXT NOT NULL DEFAULT '',
        featured_image TEXT NOT NULL DEFAULT '',
        featured_alt TEXT NOT NULL DEFAULT '',
        inline_images_json TEXT NOT NULL DEFAULT '[]',
        category TEXT NOT NULL DEFAULT 'Journal',
        tags_json TEXT NOT NULL DEFAULT '[]',
        author TEXT NOT NULL DEFAULT 'AASRA Editorial',
        status TEXT NOT NULL DEFAULT 'draft',
        seo_title TEXT NOT NULL DEFAULT '',
        seo_description TEXT NOT NULL DEFAULT '',
        focus_keyword TEXT NOT NULL DEFAULT '',
        canonical_url TEXT NOT NULL DEFAULT '',
        og_image TEXT NOT NULL DEFAULT '',
        published_at TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    await db.prepare(
      'CREATE INDEX IF NOT EXISTS idx_blog_posts_status_pub ON blog_posts(status, published_at DESC)'
    ).run();
  } catch (err) {
    console.warn('[POSTS] ensureBlogTables failed:', err && err.message ? err.message : err);
  }
}

export function slugifyPost(raw, fallback = 'post') {
  const s = String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96);
  return s || fallback;
}

export function cleanSafeUrl(raw) {
  const v = String(raw || '').trim();
  if (!v) return '';
  if (/^\/(?!\/)/.test(v)) return v.slice(0, 500);
  if (/^https?:\/\//i.test(v)) return v.slice(0, 500);
  return '';
}

export function sanitizePostHtml(html) {
  let out = String(html || '').slice(0, 120000);
  // Strip dangerous executable tags and attributes while keeping rich editorial formatting
  out = out
    .replace(/<\s*(script|style|iframe|object|embed|form|input|button|textarea|select|meta|link|base)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|style|iframe|object|embed|form|input|button|textarea|select|meta|link|base)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(?:"\s*(?:javascript|vbscript|data):[^"]*"|'\s*(?:javascript|vbscript|data):[^']*')/gi, '$1="#"');
  return out.trim();
}

export function normalizeInlineImages(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const clean = [];
  for (const item of list.slice(0, 40)) {
    if (!item || typeof item !== 'object') continue;
    const url = cleanSafeUrl(item.url || '');
    if (!url) continue;
    clean.push({
      url,
      alt: sanitizeString(String(item.alt || ''), 300),
      caption: sanitizeString(String(item.caption || ''), 300),
    });
  }
  return clean;
}

export function normalizeTags(raw) {
  const arr = Array.isArray(raw)
    ? raw
    : String(raw || '').split(',').map((s) => s.trim());
  const seen = new Set();
  const out = [];
  for (const t of arr) {
    const clean = sanitizeString(String(t || ''), 48);
    if (!clean) continue;
    const k = clean.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(clean);
    if (out.length >= 20) break;
  }
  return out;
}

export function stripHtmlToText(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatPostRow(row) {
  if (!row) return null;
  let inlineImages = [];
  let tags = [];
  try { inlineImages = JSON.parse(row.inline_images_json || '[]'); } catch {}
  try { tags = JSON.parse(row.tags_json || '[]'); } catch {}
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt || '',
    content_html: row.content_html || '',
    featured_image: row.featured_image || '',
    featured_alt: row.featured_alt || '',
    inline_images: Array.isArray(inlineImages) ? inlineImages : [],
    category: row.category || 'Journal',
    tags: Array.isArray(tags) ? tags : [],
    author: row.author || 'AASRA Editorial',
    status: row.status || 'draft',
    seo_title: row.seo_title || '',
    seo_description: row.seo_description || '',
    focus_keyword: row.focus_keyword || '',
    canonical_url: row.canonical_url || '',
    og_image: row.og_image || '',
    published_at: row.published_at || '',
    created_at: row.created_at || '',
    updated_at: row.updated_at || '',
  };
}
