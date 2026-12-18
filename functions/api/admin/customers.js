/**
 * GET /api/admin/customers
 *   -> Aggregated customer directory from D1 `orders` (cross-checked with `newsletter`)
 *   -> ?q=search&sort=recent|spent|orders|name&limit=50&offset=0
 *   -> ?format=csv downloads Customer Directory CSV
 *   -> ?customer=<key> returns customer profile + full order history
 */

import { requireAdminAuth, jsonResponse, errorResponse } from '../../lib/admin-auth.js';
import { sanitizeString, normalizePhone } from '../../lib/validation.js';

const PAID_STATUSES = new Set(['paid', 'packed', 'shipped', 'delivered']);

function csvCell(v, neutralizeFormula = false) {
  let s = String(v ?? '');
  if (neutralizeFormula && /^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function customerKeyForOrder(order) {
  const email = String(order?.email || '').trim().toLowerCase();
  if (email && email.includes('@')) return email;
  const phone = normalizePhone(order?.phone || '') || String(order?.phone || '').replace(/[^\d]/g, '');
  return phone ? `phone:${phone}` : `order:${order?.id || ''}`;
}

export async function onRequestGet({ request, env }) {
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const customerParam = String(sanitizeString(url.searchParams.get('customer'), 160) || '').toLowerCase();
  const q = String(sanitizeString(url.searchParams.get('q'), 80) || '').toLowerCase();
  const sort = String(sanitizeString(url.searchParams.get('sort'), 24) || '').toLowerCase() || 'recent';
  const format = String(sanitizeString(url.searchParams.get('format'), 16) || '').toLowerCase();
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 100));
  const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);

  const [ordersRes, nlRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, status, customer_name, phone, email, city, address, total,
              payment_type, courier, tracking_number, created_at, updated_at
       FROM orders
       ORDER BY created_at DESC
       LIMIT 5000`
    ).all(),
    env.DB.prepare('SELECT email, unsubscribed_at FROM newsletter LIMIT 2000')
      .all()
      .catch(() => ({ results: [] })),
  ]);

  const nlSet = new Set(
    (nlRes.results || [])
      .filter((r) => !r.unsubscribed_at)
      .map((r) => String(r.email || '').trim().toLowerCase())
      .filter(Boolean)
  );

  const map = new Map();
  for (const o of ordersRes.results || []) {
    if (String(o.status || '').toLowerCase() === 'trash') continue;
    const key = customerKeyForOrder(o);
    const email = String(o.email || '').trim().toLowerCase();
    const isPaid = PAID_STATUSES.has(String(o.status || '').toLowerCase());
    const amount = Number(o.total) || 0;

    let entry = map.get(key);
    if (!entry) {
      entry = {
        key,
        name: String(o.customer_name || '').trim(),
        email,
        phone: String(o.phone || '').trim(),
        city: String(o.city || '').trim(),
        address: String(o.address || '').trim(),
        orders_count: 0,
        paid_orders_count: 0,
        total_spent_pkr: 0,
        last_order_id: o.id,
        last_order_status: o.status,
        last_order_at: o.created_at,
        first_order_at: o.created_at,
        newsletter_subscribed: Boolean(email && nlSet.has(email)),
        orders: [],
      };
      map.set(key, entry);
    }

    if (!entry.name && o.customer_name) entry.name = String(o.customer_name).trim();
    if (!entry.phone && o.phone) entry.phone = String(o.phone).trim();
    if (!entry.city && o.city) entry.city = String(o.city).trim();
    if (!entry.address && o.address) entry.address = String(o.address).trim();
    if (email && nlSet.has(email)) entry.newsletter_subscribed = true;

    entry.orders_count += 1;
    if (isPaid) {
      entry.paid_orders_count += 1;
      entry.total_spent_pkr += amount;
    }
    if (o.created_at && (!entry.first_order_at || o.created_at < entry.first_order_at)) {
      entry.first_order_at = o.created_at;
    }
    entry.orders.push({
      id: o.id,
      status: o.status,
      total: amount,
      city: o.city,
      courier: o.courier || '',
      tracking_number: o.tracking_number || '',
      created_at: o.created_at,
    });
  }

  if (customerParam) {
    const match = map.get(customerParam) || [...map.values()].find((c) => c.email === customerParam || c.key === customerParam);
    if (!match) return errorResponse('customer not found', 404, 'not_found');
    const { orders, ...profile } = match;
    return jsonResponse({ ok: true, customer: profile, orders });
  }

  const allCustomers = [...map.values()].map(({ orders, ...rest }) => rest);
  const summary = {
    total_customers: allCustomers.length,
    repeat_customers: allCustomers.filter((c) => c.paid_orders_count >= 2).length,
    total_revenue_pkr: allCustomers.reduce((acc, c) => acc + c.total_spent_pkr, 0),
    newsletter_customers: allCustomers.filter((c) => c.newsletter_subscribed).length,
  };

  let filtered = allCustomers;
  if (q) {
    filtered = allCustomers.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        c.city.toLowerCase().includes(q)
    );
  }

  filtered.sort((a, b) => {
    if (sort === 'spent') return b.total_spent_pkr - a.total_spent_pkr || b.orders_count - a.orders_count;
    if (sort === 'orders') return b.orders_count - a.orders_count || b.total_spent_pkr - a.total_spent_pkr;
    if (sort === 'name') return a.name.localeCompare(b.name);
    return String(b.last_order_at || '').localeCompare(String(a.last_order_at || ''));
  });

  if (format === 'csv') {
    const lines = [
      'Name,Email,Phone,City,Address,Orders,Paid Orders,Lifetime Spent (PKR),Newsletter,Last Order ID,Last Order Status,Last Order Date',
    ];
    for (const c of filtered) {
      lines.push(
        [
          csvCell(c.name, true),
          csvCell(c.email, true),
          csvCell(c.phone, true),
          csvCell(c.city, true),
          csvCell(c.address, true),
          csvCell(c.orders_count),
          csvCell(c.paid_orders_count),
          csvCell(c.total_spent_pkr),
          csvCell(c.newsletter_subscribed ? 'Yes' : 'No'),
          csvCell(c.last_order_id),
          csvCell(c.last_order_status),
          csvCell(c.last_order_at),
        ].join(',')
      );
    }
    const stamp = new Date().toISOString().slice(0, 10);
    return new Response(lines.join('\n') + '\n', {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="aasra-customers-${stamp}.csv"`,
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  }

  const paged = filtered.slice(offset, offset + limit);
  return jsonResponse({
    ok: true,
    customers: paged,
    total: filtered.length,
    summary,
    limit,
    offset,
  });
}
