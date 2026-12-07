/**
 * Shared storefront layout defaults, normalizer, and D1 table helper.
 * Used by /api/admin/layout, /api/catalog, src/index.js, and Astro pages.
 */
import { sanitizeString } from './validation.js';

export const STOREFRONT_SECTIONS = ['hero', 'collections', 'featured_rail', 'campaign_drop', 'focus'];

export const DEFAULT_STOREFRONT_CONFIG = {
  announcement: {
    enabled: true,
    text: 'Free delivery on orders over PKR 10,000 · Dispatched in 2 days · Returns within 7 days',
    href: '',
  },
  mega_feature: {
    img: '/images/look/banner-runway.jpg',
    kicker: 'The campaign',
    title: 'Spring / Summer, slowly made',
    href: '/women/new-in',
  },
  hero: {
    enabled: true,
    img: '/images/look/banner-runway.jpg',
    alt: 'Two models in handloom linen on a sunlit runway',
    kicker: 'Spring / Summer — The Handloom Edit',
    title: 'Wear the slow made',
    lede: 'Handloom linen, natural dyes and small runs, made close to home in Pakistan.',
    cta1_label: 'Shop Women',
    cta1_href: '/women',
    cta2_label: 'Shop Men',
    cta2_href: '/men',
  },
  collections: {
    enabled: true,
    items: [
      {
        id: 'c1',
        kicker: 'Women',
        title: 'Dresses & Kurtas',
        href: '/women/dresses',
        img1: '/images/garments/w-dress-clay.jpg',
        img2: '/images/garments/w-kurta-ivory.jpg',
        alt: 'Clay wrap dress and ivory kurta',
        enabled: true,
      },
      {
        id: 'c2',
        kicker: 'Women',
        title: 'Outerwear & Shawls',
        href: '/women/outerwear',
        img1: '/images/garments/w-coat-sand.jpg',
        img2: '/images/garments/w-cardigan-olive.jpg',
        alt: 'Sand coat and olive cardigan',
        enabled: true,
      },
      {
        id: 'c3',
        kicker: 'Men',
        title: 'Shirts & Kurtas',
        href: '/men/shirts',
        img1: '/images/garments/m-shirt-slate.jpg',
        img2: '/images/garments/m-kurta-indigo.jpg',
        alt: 'Slate shirt and indigo kurta',
        enabled: true,
      },
      {
        id: 'c4',
        kicker: 'Men',
        title: 'Knitwear',
        href: '/men/knitwear',
        img1: '/images/garments/m-crew-charcoal.jpg',
        img2: '/images/garments/m-shirt-slate.jpg',
        alt: 'Charcoal knit and slate shirt',
        enabled: true,
      },
    ],
  },
  featured_rail: {
    enabled: true,
    kicker: 'Fresh off the loom',
    title: 'New in',
    link_label: 'View all',
    link_href: '/women/new-in',
    source: 'new-in',
    gender: 'all',
    limit: 6,
  },
  campaign_drop: {
    enabled: true,
    img: '/images/look/denim-drop-banner.jpg',
    alt: 'Two models in indigo denim walking on a sunlit street',
    kicker: 'New season',
    title: 'New Denim Drop',
    cta1_label: "Women's denim",
    cta1_href: '/women/denim',
    cta2_label: "Men's denim",
    cta2_href: '/men/denim',
    rail_kicker: 'Denim',
    rail_title: 'Shop the drop',
    rail_link_label: 'View all',
    rail_link_href: '/shop',
    source: 'category:denim',
    gender: 'all',
    limit: 8,
  },
  focus: {
    enabled: true,
    title: 'Categories in Focus',
  },
  section_order: [...STOREFRONT_SECTIONS],
};

function safeUrlOrData(val, fallback = '') {
  const s = typeof val === 'string' ? val.trim() : '';
  if (!s) return fallback;
  if (s.startsWith('/') && !s.startsWith('//')) return s.slice(0, 500);
  if (/^https?:\/\//i.test(s)) return s.slice(0, 500);
  if (/^data:image\/(png|jpe?g|webp|avif|gif);base64,/i.test(s) && s.length <= 500000) return s;
  return fallback;
}

function safeHref(val, fallback = '') {
  const s = typeof val === 'string' ? val.trim() : '';
  if (!s) return fallback;
  if ((s.startsWith('/') && !s.startsWith('//')) || /^https?:\/\//i.test(s)) return s.slice(0, 300);
  return fallback;
}

function cleanStr(val, fallback, max = 140) {
  if (val === undefined || val === null) return fallback;
  return sanitizeString(String(val), max);
}

function cleanSource(val, fallback) {
  const s = sanitizeString(String(val || ''), 60).trim();
  if (!s) return fallback;
  if (s === 'new-in' || s === 'all' || /^category:[a-z0-9-]+$/i.test(s) || /^badge:[a-z0-9 -]+$/i.test(s)) {
    return s;
  }
  return fallback;
}

export function cloneDefaultStorefrontConfig() {
  return JSON.parse(JSON.stringify(DEFAULT_STOREFRONT_CONFIG));
}

export function normalizeStorefrontConfig(raw) {
  const base = cloneDefaultStorefrontConfig();
  if (!raw || typeof raw !== 'object') return base;

  if (raw.announcement && typeof raw.announcement === 'object') {
    base.announcement.enabled = raw.announcement.enabled !== false;
    base.announcement.text = cleanStr(raw.announcement.text, base.announcement.text, 220);
    base.announcement.href = safeHref(raw.announcement.href, '');
  }

  if (raw.mega_feature && typeof raw.mega_feature === 'object') {
    base.mega_feature.img = safeUrlOrData(raw.mega_feature.img, base.mega_feature.img);
    base.mega_feature.kicker = cleanStr(raw.mega_feature.kicker, base.mega_feature.kicker, 60);
    base.mega_feature.title = cleanStr(raw.mega_feature.title, base.mega_feature.title, 100);
    base.mega_feature.href = safeHref(raw.mega_feature.href, base.mega_feature.href);
  }

  if (raw.hero && typeof raw.hero === 'object') {
    base.hero.enabled = raw.hero.enabled !== false;
    base.hero.img = safeUrlOrData(raw.hero.img, base.hero.img);
    base.hero.alt = cleanStr(raw.hero.alt, base.hero.alt, 180);
    base.hero.kicker = cleanStr(raw.hero.kicker, base.hero.kicker, 100);
    base.hero.title = cleanStr(raw.hero.title, base.hero.title, 120);
    base.hero.lede = cleanStr(raw.hero.lede, base.hero.lede, 240);
    base.hero.cta1_label = cleanStr(raw.hero.cta1_label, base.hero.cta1_label, 48);
    base.hero.cta1_href = safeHref(raw.hero.cta1_href, base.hero.cta1_href);
    base.hero.cta2_label = cleanStr(raw.hero.cta2_label, base.hero.cta2_label, 48);
    base.hero.cta2_href = safeHref(raw.hero.cta2_href, base.hero.cta2_href);
  }

  if (raw.collections && typeof raw.collections === 'object') {
    base.collections.enabled = raw.collections.enabled !== false;
    if (Array.isArray(raw.collections.items)) {
      const items = raw.collections.items
        .slice(0, 12)
        .map((it, idx) => {
          if (!it || typeof it !== 'object') return null;
          const kicker = ['Women', 'Men'].includes(it.kicker) ? it.kicker : 'Women';
          const title = cleanStr(it.title, '', 80);
          if (!title) return null;
          return {
            id: cleanStr(it.id, `c${idx + 1}`, 24) || `c${idx + 1}`,
            kicker,
            title,
            href: safeHref(it.href, kicker === 'Men' ? '/men' : '/women'),
            img1: safeUrlOrData(it.img1, '/images/garments/w-dress-clay.jpg'),
            img2: safeUrlOrData(it.img2, '/images/garments/w-kurta-ivory.jpg'),
            alt: cleanStr(it.alt, title, 160),
            enabled: it.enabled !== false,
          };
        })
        .filter(Boolean);
      if (items.length) base.collections.items = items;
    }
  }

  if (raw.featured_rail && typeof raw.featured_rail === 'object') {
    base.featured_rail.enabled = raw.featured_rail.enabled !== false;
    base.featured_rail.kicker = cleanStr(raw.featured_rail.kicker, base.featured_rail.kicker, 80);
    base.featured_rail.title = cleanStr(raw.featured_rail.title, base.featured_rail.title, 80);
    base.featured_rail.link_label = cleanStr(raw.featured_rail.link_label, base.featured_rail.link_label, 40);
    base.featured_rail.link_href = safeHref(raw.featured_rail.link_href, base.featured_rail.link_href);
    base.featured_rail.source = cleanSource(raw.featured_rail.source, base.featured_rail.source);
    base.featured_rail.gender = ['all', 'women', 'men'].includes(raw.featured_rail.gender) ? raw.featured_rail.gender : 'all';
    const lim = Number(raw.featured_rail.limit);
    base.featured_rail.limit = Number.isFinite(lim) ? Math.min(16, Math.max(2, Math.round(lim))) : base.featured_rail.limit;
  }

  if (raw.campaign_drop && typeof raw.campaign_drop === 'object') {
    base.campaign_drop.enabled = raw.campaign_drop.enabled !== false;
    base.campaign_drop.img = safeUrlOrData(raw.campaign_drop.img, base.campaign_drop.img);
    base.campaign_drop.alt = cleanStr(raw.campaign_drop.alt, base.campaign_drop.alt, 180);
    base.campaign_drop.kicker = cleanStr(raw.campaign_drop.kicker, base.campaign_drop.kicker, 80);
    base.campaign_drop.title = cleanStr(raw.campaign_drop.title, base.campaign_drop.title, 100);
    base.campaign_drop.cta1_label = cleanStr(raw.campaign_drop.cta1_label, base.campaign_drop.cta1_label, 48);
    base.campaign_drop.cta1_href = safeHref(raw.campaign_drop.cta1_href, base.campaign_drop.cta1_href);
    base.campaign_drop.cta2_label = cleanStr(raw.campaign_drop.cta2_label, base.campaign_drop.cta2_label, 48);
    base.campaign_drop.cta2_href = safeHref(raw.campaign_drop.cta2_href, base.campaign_drop.cta2_href);
    base.campaign_drop.rail_kicker = cleanStr(raw.campaign_drop.rail_kicker, base.campaign_drop.rail_kicker, 80);
    base.campaign_drop.rail_title = cleanStr(raw.campaign_drop.rail_title, base.campaign_drop.rail_title, 80);
    base.campaign_drop.rail_link_label = cleanStr(raw.campaign_drop.rail_link_label, base.campaign_drop.rail_link_label, 40);
    base.campaign_drop.rail_link_href = safeHref(raw.campaign_drop.rail_link_href, base.campaign_drop.rail_link_href);
    base.campaign_drop.source = cleanSource(raw.campaign_drop.source, base.campaign_drop.source);
    base.campaign_drop.gender = ['all', 'women', 'men'].includes(raw.campaign_drop.gender) ? raw.campaign_drop.gender : 'all';
    const lim = Number(raw.campaign_drop.limit);
    base.campaign_drop.limit = Number.isFinite(lim) ? Math.min(16, Math.max(2, Math.round(lim))) : base.campaign_drop.limit;
  }

  if (raw.focus && typeof raw.focus === 'object') {
    base.focus.enabled = raw.focus.enabled !== false;
    base.focus.title = cleanStr(raw.focus.title, base.focus.title, 80);
  }

  if (Array.isArray(raw.section_order)) {
    const valid = raw.section_order.filter((s) => STOREFRONT_SECTIONS.includes(s));
    const missing = STOREFRONT_SECTIONS.filter((s) => !valid.includes(s));
    base.section_order = [...new Set([...valid, ...missing])];
  }

  return base;
}

export async function ensureStorefrontLayoutTable(db) {
  if (!db) return;
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS storefront_layout (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '',
      config_json TEXT NOT NULL,
      active_preset TEXT NOT NULL DEFAULT 'default',
      updated_at TEXT NOT NULL
    )`
  ).run();
}
