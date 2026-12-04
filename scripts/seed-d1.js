/**
 * Idempotent seed helper for the D1 database.
 * Populates missing stock rows from data/products.json (without overwriting
 * existing inventory counts) and optionally inserts sample coupon WELCOME10.
 *
 * Usage:
 *   node scripts/seed-d1.js                # defaults missing SKUs to 0
 *   node scripts/seed-d1.js --default-qty=5
 */

import { existsSync, readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const catalogPath = new URL('../data/products.json', import.meta.url);
if (!existsSync(catalogPath)) {
  execSync('node scripts/build-catalog.js', { stdio: 'inherit' });
}

const argQty = process.argv.find((a) => a.startsWith('--default-qty='));
const defaultQty = argQty ? Number(argQty.split('=')[1]) : 0;
if (!Number.isInteger(defaultQty) || defaultQty < 0) {
  console.error('Invalid --default-qty value (must be a non-negative integer).');
  process.exit(1);
}

const products = JSON.parse(readFileSync(catalogPath, 'utf8'));
const now = new Date().toISOString();
const statements = [];

function sqlStr(v) {
  return "'" + String(v).replace(/'/g, "''") + "'";
}

for (const p of products.products) {
  for (const v of p.variants) {
    statements.push(
      `INSERT OR IGNORE INTO stock (sku, quantity_available, updated_at) VALUES (${sqlStr(v.sku)}, ${defaultQty}, ${sqlStr(now)});`
    );
  }
}

// Sample coupon: WELCOME10 = 10% off, min order 5000 PKR, expires 2027-12-31
statements.push(
  `INSERT OR IGNORE INTO coupons (code, type, value, min_order, expires_at, usage_limit, used_count, created_at) VALUES ('WELCOME10', 'percentage', 10, 5000, '2027-12-31T23:59:59Z', 1000, 0, ${sqlStr(now)});`
);

console.log(statements.join('\n'));
console.error(`-- Seed generated: ${statements.length - 1} SKUs (default qty=${defaultQty}) + WELCOME10 (INSERT OR IGNORE).`);
