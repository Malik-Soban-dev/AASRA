/**
 * GET  /api/admin/layout -> returns active storefront layout config, defaults, and saved presets
 * POST /api/admin/layout -> save layout, save/apply/delete seasonal presets, or reset to default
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

  const presets = rows
    .filter((r) => r.id.startsWith('preset:'))
    .map((r) => {
      let parsed = null;
      try { parsed = normalizeStorefrontConfig(JSON.parse(r.config_json)); } catch {}
      return {
        slug: r.id.slice('preset:'.length),
        name: r.name || r.id.slice('preset:'.length),
        updated_at: r.updated_at,
        config: parsed,
      };
    })
    .filter((p) => p.config);

  return jsonResponse({
    ok: true,
    config,
    active_preset: activePreset,
    defaults: DEFAULT_STOREFRONT_CONFIG,
    presets,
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

  if (action === 'reset') {
    const def = cloneDefaultStorefrontConfig();
    await env.DB.prepare(
      `INSERT INTO storefront_layout (id, name, config_json, active_preset, updated_at)
       VALUES ('active', 'Active Storefront', ?, 'default', ?)
       ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json, active_preset = 'default', updated_at = excluded.updated_at`
    ).bind(JSON.stringify(def), now).run();
    return jsonResponse({ ok: true, config: def, active_preset: 'default', updated_at: now });
  }

  if (action === 'save_preset') {
    const name = sanitizeString(body.name, 60).trim();
    const slug = slugifyPreset(body.slug || name);
    if (!name || !slug || slug === 'default') {
      return errorResponse('Provide a valid preset name (e.g. "Eid Edit" or "Winter Sale").', 400, 'invalid_preset_name');
    }
    const cfg = normalizeStorefrontConfig(body.config);
    const id = `preset:${slug}`;
    await env.DB.prepare(
      `INSERT INTO storefront_layout (id, name, config_json, active_preset, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, config_json = excluded.config_json, updated_at = excluded.updated_at`
    ).bind(id, name, JSON.stringify(cfg), slug, now).run();

    if (body.activate !== false) {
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

  // Default: save active layout
  const cfg = normalizeStorefrontConfig(body.config);
  const presetTag = sanitizeString(body.active_preset || 'custom', 64) || 'custom';
  await env.DB.prepare(
    `INSERT INTO storefront_layout (id, name, config_json, active_preset, updated_at)
     VALUES ('active', 'Active Storefront', ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json, active_preset = excluded.active_preset, updated_at = excluded.updated_at`
  ).bind(JSON.stringify(cfg), presetTag, now).run();

  return jsonResponse({ ok: true, config: cfg, active_preset: presetTag, updated_at: now });
}
