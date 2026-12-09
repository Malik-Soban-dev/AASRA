/**
 * Shared helpers for Product Reviews & Fit Ratings + Back-in-Stock Alerts.
 */

export async function ensureReviewsAndAlertsTables(db) {
  if (!db) return;
  try {
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS product_reviews (
        id TEXT PRIMARY KEY,
        product_slug TEXT NOT NULL,
        author_name TEXT NOT NULL,
        author_email TEXT NOT NULL,
        order_id TEXT NOT NULL DEFAULT '',
        verified_purchase INTEGER NOT NULL DEFAULT 0,
        rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
        fit TEXT NOT NULL DEFAULT 'true' CHECK (fit IN ('small', 'true', 'large')),
        title TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS stock_alerts (
        id TEXT PRIMARY KEY,
        product_slug TEXT NOT NULL,
        product_name TEXT NOT NULL DEFAULT '',
        sku TEXT NOT NULL,
        color TEXT NOT NULL DEFAULT '',
        size TEXT NOT NULL DEFAULT '',
        contact_email TEXT NOT NULL,
        contact_phone TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'notified')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        notified_at TEXT NOT NULL DEFAULT ''
      )`
    ).run();
  } catch (err) {
    console.warn('[REVIEWS] ensureTables failed:', err && err.message ? err.message : err);
  }
}

export async function verifyPurchaseForEmail(db, email, productSlug, productName = '') {
  if (!db || !email || !productSlug) return { verified: false, orderId: '' };
  const normEmail = String(email).trim().toLowerCase();
  const slugLower = String(productSlug).trim().toLowerCase();
  const nameLower = String(productName || '').trim().toLowerCase();
  try {
    const res = await db.prepare(
      `SELECT id, items_json FROM orders
       WHERE LOWER(customer_email) = ?
         AND payment_status IN ('paid', 'deposit_paid')
       ORDER BY created_at DESC LIMIT 25`
    ).bind(normEmail).all();
    for (const row of (res?.results || [])) {
      try {
        const items = JSON.parse(row.items_json || '[]');
        if (!Array.isArray(items)) continue;
        const matched = items.some((it) => {
          const s = String(it?.slug || it?.product_slug || it?.id || '').toLowerCase();
          const n = String(it?.name || it?.title || '').toLowerCase();
          return (s && s === slugLower) || (nameLower && n && n === nameLower);
        });
        if (matched) return { verified: true, orderId: row.id || '' };
      } catch {}
    }
  } catch {}
  return { verified: false, orderId: '' };
}

export async function getProductReviewsSummary(db, slug) {
  const empty = {
    reviews: [],
    stats: { count: 0, average: 0, fit_breakdown: { small: 0, true: 0, large: 0 } },
  };
  if (!db || !slug) return empty;
  await ensureReviewsAndAlertsTables(db);
  try {
    const res = await db.prepare(
      `SELECT id, product_slug, author_name, verified_purchase, rating, fit, title, body, created_at
       FROM product_reviews
       WHERE product_slug = ? AND status = 'approved'
       ORDER BY created_at DESC LIMIT 100`
    ).bind(String(slug).trim().toLowerCase()).all();
    const rows = res?.results || [];
    if (!rows.length) return empty;
    let sum = 0;
    const fitCounts = { small: 0, true: 0, large: 0 };
    const reviews = rows.map((r) => {
      const rating = Math.min(5, Math.max(1, Number(r.rating) || 5));
      sum += rating;
      const fit = ['small', 'true', 'large'].includes(r.fit) ? r.fit : 'true';
      fitCounts[fit] += 1;
      return {
        id: r.id,
        product_slug: r.product_slug,
        author_name: r.author_name,
        verified_purchase: Number(r.verified_purchase) === 1,
        rating,
        fit,
        title: r.title || '',
        body: r.body || '',
        created_at: r.created_at,
      };
    });
    const count = reviews.length;
    return {
      reviews,
      stats: {
        count,
        average: Number((sum / count).toFixed(2)),
        fit_breakdown: fitCounts,
      },
    };
  } catch {
    return empty;
  }
}
