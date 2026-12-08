/**
 * GET  /api/admin/layout -> returns active storefront config, draft, presets (with schedules), and version history
 * POST /api/admin/layout -> save (publish), save_draft, discard_draft, save_preset, apply_preset, delete_preset, restore_history, reset
 */
import { requireAdminAuth, jsonResponse, errorResponse } from '../../lib/admin-auth.js';
import { sanitizeString } from '../../lib/validation.js';
import {
  DEFAULT_STOREFRONT_CONFIG,
  cloneDefaultStorefrontConfig,
  normalizeStorefrontConfig,
  ensureStorefrontLayoutTable,
} from '../../lib/storefront.js';

function slugifyPreset(name) {
  return String(name || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

async function snapshotActiveToHistory(db, now) {
  try {
    const cur = await db.prepare("SELECT name, config_json, active_preset, updated_at FROM storefront_layout WHERE id = 'active'").first();
    if (!cur || !cur.config_json) return;
    const histId = `history:${Date.now()}`;
    const label = `${cur.active_preset || 'custom'} (${(cur.updated_at || now).slice(0, 16).replace('T', ' ')})`;
    await db.prepare(
      `INSERT INTO storefront_layout (id, name, config_json, active_preset, updated_at)
       VALUES (?, ?, ?, ?, ?)`
    ).bind(histId, label, cur.config_json, cur.active_preset || 'custom', now).run();

    const hRows = await db.prepare("SELECT id FROM storefront_layout WHERE id LIKE 'history:%' ORDER BY id DESC").all();
    const list = (hRows && hRows.results) || [];
    for (const old of list.slice(10)) {
      await db.prepare('DELETE FROM storefront_layout WHERE id = ?').bind(old.id).run();
    }
  } catch {}
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  await ensureStorefrontLayoutTable(env.DB);
  const res = await env.DB.prepare('SELECT id, name, config_json, active_preset, updated_at FROM storefront_layout').all();
  const rows = (res && res.results) || [];

  const activeRow = rows.find((r) => r.id === 'active');
  let config = cloneDefaultStorefrontConfig();
  let activePreset = 'default';
  if (activeRow) {
    try { config = normalizeStorefrontConfig(JSON.parse(activeRow.config_json)); } catch {}
    activePreset = activeRow.active_preset || 'custom';
  }

  const draftRow = rows.find((r) => r.id === 'draft');
  let draft = null;
  if (draftRow?.config_json) {
    try { draft = normalizeStorefrontConfig(JSON.parse(draftRow.config_json)); } catch {}
  }

  const presets = rows
    .filter((r) => r.id.startsWith('preset:'))
    .map((r) => {
      let parsed = null;
      let rawParsed = null;
      try {
        rawParsed = JSON.parse(r.config_json);
        parsed = normalizeStorefrontConfig(rawParsed);
      } catch {}
      return {
        slug: r.id.slice('preset:'.length),
        name: r.name || r.id.slice('preset:'.length),
        start_at: rawParsed?._schedule?.start_at || '',
        end_at: rawParsed?._schedule?.end_at || '',
        updated_at: r.updated_at,
        config: parsed,
      };
    })
    .filter((p) => p.config);

  const history = rows
    .filter((r) => r.id.startsWith('history:'))
    .sort((a, b) => (b.id > a.id ? 1 : -1))
    .slice(0, 10)
    .map((r) => ({
      id: r.id,
      name: r.name || r.updated_at,
      active_preset: r.active_preset || 'custom',
      updated_at: r.updated_at,
    }));

  return jsonResponse({
    ok: true,
    config,
    draft,
    has_draft: Boolean(draft),
    active_preset: activePreset,
    defaults: DEFAULT_STOREFRONT_CONFIG,
    presets,
    history,
    updated_at: activeRow?.updated_at || null,
  });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  let body;
  try { body = await request.json(); } catch { return errorResponse('invalid JSON body', 400, 'invalid_json'); }

  await ensureStorefrontLayoutTable(env.DB);
  const action = sanitizeString(body.action || 'save', 24).toLowerCase();
  const now = new Date().toISOString();

  if (action === 'save_draft') {
    const cfg = normalizeStorefrontConfig(body.config);
    await env.DB.prepare(
      `INSERT INTO storefront_layout (id, name, config_json, active_preset, updated_at)
       VALUES ('draft', 'Draft Storefront', ?, 'draft', ?)
       ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at`
    ).bind(JSON.stringify(cfg), now).run();
    return jsonResponse({ ok: true, draft: cfg, has_draft: true, updated_at: now });
  }

  if (action === 'discard_draft') {
    await env.DB.prepare("DELETE FROM storefront_layout WHERE id = 'draft'").run();
    return jsonResponse({ ok: true, has_draft: false });
  }

  if (action === 'reset') {
    await snapshotActiveToHistory(env.DB, now);
    const def = cloneDefaultStorefrontConfig();
    await env.DB.prepare(
      `INSERT INTO storefront_layout (id, name, config_json, active_preset, updated_at)
       VALUES ('active', 'Active Storefront', ?, 'default', ?)
       ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json, active_preset = 'default', updated_at = excluded.updated_at`
    ).bind(JSON.stringify(def), now).run();
    await env.DB.prepare("DELETE FROM storefront_layout WHERE id = 'draft'").run();
    return jsonResponse({ ok: true, config: def, active_preset: 'default', updated_at: now });
  }

  if (action === 'save_preset') {
    const name = sanitizeString(body.name, 60).trim();
    const slug = slugifyPreset(body.slug || name);
    if (!name || !slug || slug === 'default') {
      return errorResponse('Provide a valid preset name (e.g. "Eid Edit" or "Winter Sale").', 400, 'invalid_preset_name');
    }
    const cfg = normalizeStorefrontConfig(body.config);
    const startAt = sanitizeString(body.start_at || body.schedule?.start_at || '', 40).trim();
    const endAt = sanitizeString(body.end_at || body.schedule?.end_at || '', 40).trim();
    const storedObj = (startAt || endAt) ? { ...cfg, _schedule: { start_at: startAt, end_at: endAt } } : cfg;
    const id = `preset:${slug}`;
    await env.DB.prepare(
      `INSERT INTO storefront_layout (id, name, config_json, active_preset, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, config_json = excluded.config_json, updated_at = excluded.updated_at`
    ).bind(id, name, JSON.stringify(storedObj), slug, now).run();

    if (body.activate !== false) {
      await snapshotActiveToHistory(env.DB, now);
      await env.DB.prepare(
        `INSERT INTO storefront_layout (id, name, config_json, active_preset, updated_at)
         VALUES ('active', 'Active Storefront', ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json, active_preset = excluded.active_preset, updated_at = excluded.updated_at`
      ).bind(JSON.stringify(cfg), slug, now).run();
    }
    return jsonResponse({ ok: true, slug, name, config: cfg, active_preset: body.activate !== false ? slug : undefined, updated_at: now });
  }

  if (action === 'apply_preset') {
    const slug = slugifyPreset(body.slug || '');
    if (!slug) return errorResponse('preset slug is required', 400, 'missing_slug');
    await snapshotActiveToHistory(env.DB, now);
    if (slug === 'default') {
      const def = cloneDefaultStorefrontConfig();
      await env.DB.prepare(
        `INSERT INTO storefront_layout (id, name, config_json, active_preset, updated_at)
         VALUES ('active', 'Active Storefront', ?, 'default', ?)
         ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json, active_preset = 'default', updated_at = excluded.updated_at`
      ).bind(JSON.stringify(def), now).run();
      return jsonResponse({ ok: true, config: def, active_preset: 'default', updated_at: now });
    }
    const row = await env.DB.prepare('SELECT name, config_json FROM storefront_layout WHERE id = ?').bind(`preset:${slug}`).first();
    if (!row) return errorResponse('Preset not found', 404, 'preset_not_found');
    let cfg = cloneDefaultStorefrontConfig();
    try { cfg = normalizeStorefrontConfig(JSON.parse(row.config_json)); } catch {}
    await env.DB.prepare(
      `INSERT INTO storefront_layout (id, name, config_json, active_preset, updated_at)
       VALUES ('active', 'Active Storefront', ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json, active_preset = excluded.active_preset, updated_at = excluded.updated_at`
    ).bind(JSON.stringify(cfg), slug, now).run();
    return jsonResponse({ ok: true, config: cfg, active_preset: slug, updated_at: now });
  }

  if (action === 'delete_preset') {
    const slug = slugifyPreset(body.slug || '');
    if (!slug || slug === 'default') return errorResponse('Cannot delete default preset', 400, 'invalid_slug');
    await env.DB.prepare('DELETE FROM storefront_layout WHERE id = ?').bind(`preset:${slug}`).run();
    return jsonResponse({ ok: true, deleted: slug });
  }

  if (action === 'restore_history') {
    const histId = sanitizeString(body.history_id || body.id || '', 48);
    if (!histId.startsWith('history:')) return errorResponse('Invalid history id', 400, 'invalid_history_id');
    const row = await env.DB.prepare('SELECT config_json, active_preset FROM storefront_layout WHERE id = ?').bind(histId).first();
    if (!row) return errorResponse('History snapshot not found', 404, 'not_found');
    await snapshotActiveToHistory(env.DB, now);
    let cfg = cloneDefaultStorefrontConfig();
    try { cfg = normalizeStorefrontConfig(JSON.parse(row.config_json)); } catch {}
    await env.DB.prepare(
      `INSERT INTO storefront_layout (id, name, config_json, active_preset, updated_at)
       VALUES ('active', 'Active Storefront', ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json, active_preset = excluded.active_preset, updated_at = excluded.updated_at`
    ).bind(JSON.stringify(cfg), row.active_preset || 'restored', now).run();
    return jsonResponse({ ok: true, config: cfg, active_preset: row.active_preset || 'restored', updated_at: now });
  }

  // Default: publish live ('save')
  await snapshotActiveToHistory(env.DB, now);
  const cfg = normalizeStorefrontConfig(body.config);
  const presetTag = sanitizeString(body.active_preset || 'custom', 64) || 'custom';
  await env.DB.prepare(
    `INSERT INTO storefront_layout (id, name, config_json, active_preset, updated_at)
     VALUES ('active', 'Active Storefront', ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json, active_preset = excluded.active_preset, updated_at = excluded.updated_at`
  ).bind(JSON.stringify(cfg), presetTag, now).run();
  await env.DB.prepare("DELETE FROM storefront_layout WHERE id = 'draft'").run();

  return jsonResponse({ ok: true, config: cfg, active_preset: presetTag, has_draft: false, updated_at: now });
}
