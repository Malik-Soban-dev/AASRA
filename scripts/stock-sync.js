/**
 * Safe 256-SKU inventory helper for AASRA D1 `stock` table.
 *
 * Commands:
 *   node scripts/stock-sync.js export [out.csv]        Write editable CSV of all catalog SKUs
 *   node scripts/stock-sync.js sql <in.csv> [out.sql]  Convert edited CSV to UPSERT SQL for D1
 *   node scripts/stock-sync.js seed-missing [qty=0]    Emit INSERT OR IGNORE SQL for missing SKUs
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

function loadCatalog() {
  const catalogPath = new URL('../data/products.json', import.meta.url);
  if (!existsSync(catalogPath)) {
    execSync('node scripts/build-catalog.js', { stdio: 'inherit' });
  }
  return JSON.parse(readFileSync(catalogPath, 'utf8'));
}

function sqlStr(v) {
  return "'" + String(v).replace(/'/g, "''") + "'";
}

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function parseCsv(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];
  const parseLine = (line) => {
    const out = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQuotes) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') { inQuotes = false; }
        else { cur += ch; }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        out.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out;
  };
  const headers = parseLine(lines[0]).map((h) => h.trim().toLowerCase());
  return lines.slice(1).map((line) => {
    const cols = parseLine(line);
    const row = {};
    headers.forEach((h, idx) => { row[h] = (cols[idx] ?? '').trim(); });
    return row;
  });
}

export function generateSeedMissingSql(catalog, defaultQty = 0, now = new Date().toISOString()) {
  if (!Number.isInteger(defaultQty) || defaultQty < 0) {
    throw new Error('defaultQty must be a non-negative integer');
  }
  const stmts = [];
  for (const p of catalog.products) {
    for (const v of p.variants) {
      stmts.push(
        `INSERT OR IGNORE INTO stock (sku, quantity_available, updated_at) VALUES (${sqlStr(v.sku)}, ${defaultQty}, ${sqlStr(now)});`
      );
    }
  }
  return stmts.join('\n') + '\n';
}

export function generateCsvTemplate(catalog) {
  const rows = ['sku,product_id,product_name,colour,size,price_pkr,quantity_available'];
  for (const p of catalog.products) {
    for (const v of p.variants) {
      rows.push([
        csvCell(v.sku),
        csvCell(p.id),
        csvCell(p.name),
        csvCell(v.colour || v.color || ''),
        csvCell(v.size || ''),
        csvCell(p.price_pkr),
        '0',
      ].join(','));
    }
  }
  return rows.join('\n') + '\n';
}

export function generateUpsertSqlFromCsv(catalog, csvText, now = new Date().toISOString()) {
  const validSkus = new Set();
  for (const p of catalog.products) {
    for (const v of p.variants) validSkus.add(v.sku);
  }
  const rows = parseCsv(csvText);
  if (rows.length === 0) throw new Error('CSV has no data rows');

  const seen = new Set();
  const stmts = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const sku = r.sku;
    const rawQty = r.quantity_available !== undefined ? r.quantity_available : r.qty;
    if (!sku) throw new Error(`Row ${i + 2}: missing sku`);
    if (!validSkus.has(sku)) throw new Error(`Row ${i + 2}: unknown catalog sku "${sku}"`);
    if (seen.has(sku)) throw new Error(`Row ${i + 2}: duplicate sku "${sku}"`);
    seen.add(sku);

    const qty = Number(rawQty);
    if (!Number.isInteger(qty) || qty < 0) {
      throw new Error(`Row ${i + 2} (${sku}): quantity_available must be an integer >= 0 (got "${rawQty}")`);
    }
    stmts.push(
      `INSERT INTO stock (sku, quantity_available, updated_at) VALUES (${sqlStr(sku)}, ${qty}, ${sqlStr(now)}) ` +
      `ON CONFLICT(sku) DO UPDATE SET quantity_available = excluded.quantity_available, updated_at = excluded.updated_at;`
    );
  }

  const missing = [...validSkus].filter((s) => !seen.has(s));
  return {
    sql: stmts.join('\n') + '\n',
    count: stmts.length,
    missingSkus: missing,
  };
}

const isCli = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'));
if (isCli) {
  const cmd = process.argv[2] || 'help';
  const catalog = loadCatalog();

  if (cmd === 'export') {
    const outPath = process.argv[3] || 'inventory.csv';
    writeFileSync(outPath, generateCsvTemplate(catalog), 'utf8');
    console.log(`Wrote ${catalog.products.reduce((n, p) => n + p.variants.length, 0)} SKUs to ${outPath}`);
  } else if (cmd === 'sql') {
    const inPath = process.argv[3];
    if (!inPath) {
      console.error('Usage: node scripts/stock-sync.js sql <in.csv> [out.sql]');
      process.exit(1);
    }
    const { sql, count, missingSkus } = generateUpsertSqlFromCsv(catalog, readFileSync(inPath, 'utf8'));
    const outPath = process.argv[4];
    if (outPath) {
      writeFileSync(outPath, sql, 'utf8');
      console.error(`Wrote ${count} UPSERT statements to ${outPath}`);
    } else {
      process.stdout.write(sql);
      console.error(`Generated ${count} UPSERT statements`);
    }
    if (missingSkus.length > 0) {
      console.error(`Warning: ${missingSkus.length} catalog SKUs were not in ${inPath}`);
    }
  } else if (cmd === 'seed-missing') {
    const qty = process.argv[3] !== undefined ? Number(process.argv[3]) : 0;
    const sql = generateSeedMissingSql(catalog, qty);
    process.stdout.write(sql);
    console.error(`Generated INSERT OR IGNORE for ${catalog.products.reduce((n, p) => n + p.variants.length, 0)} SKUs (default qty=${qty})`);
  } else {
    console.log('Usage:\n  node scripts/stock-sync.js export [inventory.csv]\n  node scripts/stock-sync.js sql <inventory.csv> [stock-update.sql]\n  node scripts/stock-sync.js seed-missing [qty=0]');
  }
}
