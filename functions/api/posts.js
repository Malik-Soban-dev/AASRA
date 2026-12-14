/**
 * Public Blog Posts API:
 *   GET /api/posts           -> list published blog posts
 *   GET /api/posts?slug=...  -> fetch one published blog post
 */

import { jsonResponse, errorResponse } from '../lib/admin-auth.js';
import { ensureBlogTables, formatPostRow, slugifyPost } from '../lib/posts.js';

export async function onRequestGet({ request, env }) {
  await ensureBlogTables(env.DB);
  const url = new URL(request.url);
  const slugParam = (url.searchParams.get('slug') || '').trim();

  if (slugParam) {
    const slug = slugifyPost(slugParam, '');
    if (!slug) return errorResponse('invalid slug', 400);
    const row = await env.DB.prepare(
      "SELECT * FROM blog_posts WHERE slug = ? AND status = 'published' LIMIT 1"
    ).bind(slug).first();
    if (!row) return errorResponse('post not found', 404);
    return jsonResponse(
      { ok: true, post: formatPostRow(row) },
      200,
      { 'Cache-Control': 'public, max-age=30, stale-while-revalidate=60' }
    );
  }

  const res = await env.DB.prepare(
    "SELECT id, slug, title, excerpt, featured_image, featured_alt, category, tags_json, author, seo_title, seo_description, published_at, updated_at FROM blog_posts WHERE status = 'published' ORDER BY COALESCE(NULLIF(published_at, ''), created_at) DESC LIMIT 100"
  ).all();

  const posts = (res && res.results ? res.results : []).map((row) => {
    let tags = [];
    try { tags = JSON.parse(row.tags_json || '[]'); } catch {}
    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      excerpt: row.excerpt || '',
      featured_image: row.featured_image || '',
      featured_alt: row.featured_alt || '',
      category: row.category || 'Journal',
      tags: Array.isArray(tags) ? tags : [],
      author: row.author || 'AASRA Editorial',
      seo_title: row.seo_title || '',
      seo_description: row.seo_description || '',
      published_at: row.published_at || '',
      updated_at: row.updated_at || '',
    };
  });

  return jsonResponse(
    { ok: true, posts },
    200,
    { 'Cache-Control': 'public, max-age=30, stale-while-revalidate=60' }
  );
}
