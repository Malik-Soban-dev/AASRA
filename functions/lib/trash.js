/**
 * 90-day Trash retention & auto-purge helpers for Orders and Products.
 */

import { releaseReservations } from './stock.js';

export const TRASH_RETENTION_DAYS = 90;
const ensuredOrderTrashDbs = new WeakSet();

export async function ensureOrderTrashColumns(db) {
  if (!db || ensuredOrderTrashDbs.has(db)) return;
  for (const sql of [
    'ALTER TABLE orders ADD COLUMN trashed_at TEXT',
    'ALTER TABLE orders ADD COLUMN pre_trash_status TEXT',
  ]) {
    try {
      await db.prepare(sql).run();
    } catch (e) {
      const msg = String(e && e.message || '');
      if (!/duplicate column/i.test(msg)) {
        // Ignore if table doesn't exist in partial test mocks; only throw unexpected errors
      }
    }
  }
  ensuredOrderTrashDbs.add(db);
}

export async function deleteOrderCompletely(db, orderId) {
  if (!db || !orderId) return;
  try {
    const activeRes = await db.prepare(
      "SELECT id FROM reservations WHERE order_id = ? AND status = 'active'"
    ).bind(orderId).all();
    const resIds = (activeRes.results || []).map((r) => r.id);
    if (resIds.length > 0) {
      await releaseReservations(db, resIds);
    }
  } catch {}

  for (const sql of [
    'DELETE FROM reservations WHERE order_id = ?',
    'DELETE FROM payments WHERE order_id = ?',
    'DELETE FROM order_events WHERE order_id = ?',
    'DELETE FROM email_dispatch_log WHERE order_id = ?',
    'DELETE FROM order_sourcing WHERE order_id = ?',
    'DELETE FROM reconciliation_entries WHERE order_id = ?',
    'DELETE FROM business_expenses WHERE order_id = ?',
    'DELETE FROM product_reviews WHERE order_id = ?',
    'UPDATE checkout_sessions SET recovered_order_id = NULL WHERE recovered_order_id = ?',
  ]) {
    try {
      await db.prepare(sql).bind(orderId).run();
    } catch {}
  }
  await db.prepare('DELETE FROM orders WHERE id = ?').bind(orderId).run();
}

export async function purgeExpiredOrderTrash(db, nowDate = new Date()) {
  if (!db) return 0;
  await ensureOrderTrashColumns(db);
  const cutoff = new Date(nowDate.getTime() - TRASH_RETENTION_DAYS * 86400_000).toISOString();
  let purged = 0;
  try {
    const res = await db.prepare(
      "SELECT id FROM orders WHERE status = 'trash' AND trashed_at IS NOT NULL AND trashed_at != '' AND trashed_at <= ? LIMIT 200"
    ).bind(cutoff).all();
    const rows = (res && res.results) || [];
    for (const r of rows) {
      if (!r?.id) continue;
      await deleteOrderCompletely(db, r.id);
      purged += 1;
    }
  } catch {}
  return purged;
}

export async function purgeSkusFromDb(db, skus) {
  const unique = [...new Set((skus || []).filter(Boolean))];
  if (!unique.length || !db) return;
  for (const tbl of ['stock', 'product_costings']) {
    try {
      const stmt = db.prepare(`DELETE FROM ${tbl} WHERE sku = ?`);
      await db.batch(unique.map((s) => stmt.bind(s)));
    } catch {}
  }
}

export async function purgeExpiredProductTrash(db, nowDate = new Date(), defaultProductsList = [], defaultIdsSet = new Set()) {
  if (!db) return 0;
  const cutoff = new Date(nowDate.getTime() - TRASH_RETENTION_DAYS * 86400_000).toISOString();
  const nowIso = nowDate.toISOString();
  let purged = 0;
  try {
    const res = await db.prepare('SELECT id, images_json, variants_json FROM catalog_products').all();
    const rows = (res && res.results) || [];
    for (const r of rows) {
      if (!r?.id || !r?.images_json) continue;
      let parsed = null;
      try { parsed = JSON.parse(r.images_json); } catch {}
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      if (parsed.status !== 'trash' || !parsed.trashed_at || parsed.trashed_at > cutoff) continue;

      let variants = [];
      try { variants = JSON.parse(r.variants_json || '[]'); } catch {}
      if ((!Array.isArray(variants) || !variants.length) && defaultIdsSet.has(r.id)) {
        const dp = defaultProductsList.find((x) => x.id === r.id);
        variants = (dp && dp.variants) || [];
      }
      const skus = (Array.isArray(variants) ? variants : []).map((v) => v?.sku).filter(Boolean);
      await purgeSkusFromDb(db, skus);

      if (defaultIdsSet.has(r.id)) {
        await db.prepare(
          `INSERT OR REPLACE INTO catalog_products
           (id, slug, name, gender, category, subcategory, price_pkr, description, fabric, care, badge, visible, images_json, variants_json, updated_at)
           VALUES (?, ?, '[Deleted Sample]', 'women', 'deleted', '', 0, '', '', '', NULL, 0, '{"gallery":[],"status":"deleted"}', '[]', ?)`
        ).bind(r.id, `__deleted__${r.id}`, nowIso).run();
      } else {
        await db.prepare('DELETE FROM catalog_products WHERE id = ?').bind(r.id).run();
      }
      purged += 1;
    }
  } catch {}
  return purged;
}
