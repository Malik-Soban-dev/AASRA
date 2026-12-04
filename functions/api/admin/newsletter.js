/**
 * GET /api/admin/newsletter -> lists subscribers (or downloads CSV with ?format=csv)
 */

import { requireAdminAuth, jsonResponse } from '../../lib/admin-auth.js';

export async function onRequestGet(context) {
  const { request, env } = context;
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  const rows = await env.DB.prepare(
    'SELECT email, consent, created_at FROM newsletter ORDER BY created_at DESC LIMIT 1000'
  ).all();

  const subscribers = rows.results || [];
  const url = new URL(request.url);
  if (url.searchParams.get('format') === 'csv') {
    const csvCell = (v) => {
      const s = String(v ?? '');
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lines = ['email,consent,created_at'];
    for (const s of subscribers) {
      lines.push([csvCell(s.email), csvCell(s.consent ? 'true' : 'false'), csvCell(s.created_at)].join(','));
    }
    return new Response(lines.join('\n') + '\n', {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="aasra-newsletter.csv"',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  }

  return jsonResponse({ ok: true, subscribers, count: subscribers.length });
}
