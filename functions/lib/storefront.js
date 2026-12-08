/**
 * Shared storefront flexible layout defaults, block factories, normalizer, and D1 helper.
 * Supports ACF-style flexible content blocks across Home, Women, and Men pages
 * plus backwards-compatibility with v1 section objects.
 */
import { sanitizeString } from './validation.js';

export const STOREFRONT_BLOCK_TYPES = [
  'hero',
  'collections',
  'product_rail',
  'campaign_drop',
  'focus',
  'promo_strip',
];

export const STOREFRONT_SECTIONS = ['hero', 'collections', 'featured_rail', 'campaign_drop', 'focus'];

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

function cleanSource(val, fallback = 'new-in') {
  const s = sanitizeString(String(val || ''), 60).trim();
  if (!s) return fallback;
  if (s === 'new-in' || s === 'all' || /^category:[a-z0-9-]+$/i.test(s) || /^badge:[a-z0-9 -]+$/i.test(s)) {
    return s;
  }
  return fallback;
}

function cleanSort(val, fallback = 'featured') {
  return ['featured', 'newest', 'price-asc', 'price-desc'].includes(val) ? val : fallback;
}

function cleanGender(val, fallback = 'all') {
  return ['all', 'women', 'men'].includes(val) ? val : fallback;
}

function cleanLimit(val, fallback = 6) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.min(16, Math.max(2, Math.round(n))) : fallback;
}

export function createDefaultBlock(type, id = '') {
  const uid = id || `${type}_${Date.now().toString(36)}`;
  if (type === 'hero') {
    return {
      id: uid,
      type: 'hero',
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
    };
  }
  if (type === 'collections') {
    return {
      id: uid,
      type: 'collections',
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
    };
  }
  if (type === 'product_rail') {
    return {
      id: uid,
      type: 'product_rail',
      enabled: true,
      kicker: 'Fresh off the loom',
      title: 'New in',
      link_label: 'View all',
      link_href: '/women/new-in',
      source: 'new-in',
      gender: 'all',
      sort: 'featured',
      limit: 6,
    };
  }
  if (type === 'campaign_drop') {
    return {
      id: uid,
      type: 'campaign_drop',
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
      sort: 'featured',
      limit: 8,
    };
  }
  if (type === 'focus') {
    return {
      id: uid,
      type: 'focus',
      enabled: true,
      title: 'Categories in Focus',
      mode: 'auto', // 'auto' (built-in categories) | 'custom' (admin query tabs)
      tabs: [
        { id: 'tab_new', label: 'New Arrivals', source: 'new-in', gender: 'all', sort: 'featured', limit: 8, feature_img: '/images/look/banner-runway.jpg' },
        { id: 'tab_sale', label: 'On Sale', source: 'badge:SALE', gender: 'all', sort: 'featured', limit: 8, feature_img: '/images/garments/w-dress-clay.jpg' },
        { id: 'tab_dresses', label: 'Dresses & Kurtas', source: 'category:dresses', gender: 'women', sort: 'featured', limit: 8, feature_img: '/images/garments/w-kurta-ivory.jpg' },
      ],
    };
  }
  if (type === 'promo_strip') {
    return {
      id: uid,
      type: 'promo_strip',
      enabled: true,
      eyebrow: 'Limited Season',
      title: 'Complimentary Express Delivery on Orders Over PKR 10,000',
      text: 'Small-batch handloom pieces, dispatched across Pakistan in 2 days.',
      cta_label: 'Shop the edit',
      cta_href: '/shop',
      tone: 'sand', // 'sand' | 'ink' | 'paper'
    };
  }
  return createDefaultBlock('promo_strip', uid);
}

export const DEFAULT_HOME_BLOCKS = [
  createDefaultBlock('hero', 'home_hero'),
  createDefaultBlock('collections', 'home_collections'),
  createDefaultBlock('product_rail', 'home_featured_rail'),
  createDefaultBlock('campaign_drop', 'home_campaign_drop'),
  createDefaultBlock('focus', 'home_focus'),
];

export const DEFAULT_WOMEN_BLOCKS = [
  {
    ...createDefaultBlock('hero', 'women_hero'),
    img: '/images/look/hero-women.jpg',
    alt: 'Women, spring campaign',
    kicker: 'The handloom edit',
    title: 'Women',
    lede: 'Dresses, kurtas, shawls and everyday layers woven in Pakistan.',
    cta1_label: 'Shop new in',
    cta1_href: '/women/new-in',
    cta2_label: 'Shop denim',
    cta2_href: '/women/denim',
  },
  {
    ...createDefaultBlock('collections', 'women_collections'),
    items: createDefaultBlock('collections').items.filter((x) => x.kicker === 'Women'),
  },
  {
    ...createDefaultBlock('product_rail', 'women_new_in'),
    kicker: 'Fresh off the loom',
    title: 'New in women',
    link_href: '/women/new-in',
    source: 'new-in',
    gender: 'women',
    limit: 6,
  },
  {
    ...createDefaultBlock('campaign_drop', 'women_drop'),
    cta1_label: 'Shop women denim',
    cta1_href: '/women/denim',
    cta2_label: '',
    cta2_href: '',
    rail_link_href: '/women/denim',
    gender: 'women',
    limit: 6,
  },
  {
    ...createDefaultBlock('focus', 'women_focus'),
    gender_scope: 'women',
  },
];

export const DEFAULT_MEN_BLOCKS = [
  {
    ...createDefaultBlock('hero', 'men_hero'),
    img: '/images/look/hero-men.jpg',
    alt: 'Men, spring campaign',
    kicker: 'Quiet menswear',
    title: 'Men',
    lede: 'Structured shirts, kurtas, knitwear and leather footwear.',
    cta1_label: 'Shop new in',
    cta1_href: '/men/new-in',
    cta2_label: 'Shop denim',
    cta2_href: '/men/denim',
  },
  {
    ...createDefaultBlock('collections', 'men_collections'),
    items: createDefaultBlock('collections').items.filter((x) => x.kicker === 'Men'),
  },
  {
    ...createDefaultBlock('product_rail', 'men_new_in'),
    kicker: 'Fresh off the loom',
    title: 'New in men',
    link_href: '/men/new-in',
    source: 'new-in',
    gender: 'men',
    limit: 6,
  },
  {
    ...createDefaultBlock('campaign_drop', 'men_drop'),
    cta1_label: 'Shop men denim',
    cta1_href: '/men/denim',
    cta2_label: '',
    cta2_href: '',
    rail_link_href: '/men/denim',
    gender: 'men',
    limit: 6,
  },
  {
    ...createDefaultBlock('focus', 'men_focus'),
    gender_scope: 'men',
  },
];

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
  pages: {
    home: DEFAULT_HOME_BLOCKS,
    women: DEFAULT_WOMEN_BLOCKS,
    men: DEFAULT_MEN_BLOCKS,
  },
};

export function cloneDefaultStorefrontConfig() {
  return JSON.parse(JSON.stringify(DEFAULT_STOREFRONT_CONFIG));
}

function normalizeCollectionItems(rawItems, fallbackItems) {
  if (!Array.isArray(rawItems)) return fallbackItems;
  const out = rawItems
    .slice(0, 12)
    .map((it, idx) => {
      if (!it || typeof it !== 'object') return null;
      const kicker = ['Women', 'Men'].includes(it.kicker) ? it.kicker : 'Women';
      const title = cleanStr(it.title, '', 80);
      if (!title) return null;
      return {
        id: cleanStr(it.id, `c${idx + 1}`, 32) || `c${idx + 1}`,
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
  return out.length ? out : fallbackItems;
}

function normalizeBlock(raw, idx = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const type = STOREFRONT_BLOCK_TYPES.includes(raw.type) ? raw.type : null;
  if (!type) return null;
  const def = createDefaultBlock(type, cleanStr(raw.id, `${type}_${idx + 1}`, 48) || `${type}_${idx + 1}`);
  def.enabled = raw.enabled !== false;

  if (type === 'hero') {
    def.img = safeUrlOrData(raw.img, def.img);
    def.alt = cleanStr(raw.alt, def.alt, 180);
    def.kicker = cleanStr(raw.kicker, def.kicker, 100);
    def.title = cleanStr(raw.title, def.title, 120);
    def.lede = cleanStr(raw.lede, def.lede, 240);
    def.cta1_label = cleanStr(raw.cta1_label, def.cta1_label, 48);
    def.cta1_href = safeHref(raw.cta1_href, def.cta1_href);
    def.cta2_label = cleanStr(raw.cta2_label, def.cta2_label, 48);
    def.cta2_href = safeHref(raw.cta2_href, def.cta2_href);
  } else if (type === 'collections') {
    def.items = normalizeCollectionItems(raw.items, def.items);
  } else if (type === 'product_rail') {
    def.kicker = cleanStr(raw.kicker, def.kicker, 80);
    def.title = cleanStr(raw.title, def.title, 80);
    def.link_label = cleanStr(raw.link_label, def.link_label, 40);
    def.link_href = safeHref(raw.link_href, def.link_href);
    def.source = cleanSource(raw.source, def.source);
    def.gender = cleanGender(raw.gender, def.gender);
    def.sort = cleanSort(raw.sort, def.sort);
    def.limit = cleanLimit(raw.limit, def.limit);
  } else if (type === 'campaign_drop') {
    def.img = safeUrlOrData(raw.img, def.img);
    def.alt = cleanStr(raw.alt, def.alt, 180);
    def.kicker = cleanStr(raw.kicker, def.kicker, 80);
    def.title = cleanStr(raw.title, def.title, 100);
    def.cta1_label = cleanStr(raw.cta1_label, def.cta1_label, 48);
    def.cta1_href = safeHref(raw.cta1_href, def.cta1_href);
    def.cta2_label = cleanStr(raw.cta2_label, def.cta2_label, 48);
    def.cta2_href = safeHref(raw.cta2_href, def.cta2_href);
    def.rail_kicker = cleanStr(raw.rail_kicker, def.rail_kicker, 80);
    def.rail_title = cleanStr(raw.rail_title, def.rail_title, 80);
    def.rail_link_label = cleanStr(raw.rail_link_label, def.rail_link_label, 40);
    def.rail_link_href = safeHref(raw.rail_link_href, def.rail_link_href);
    def.source = cleanSource(raw.source, def.source);
    def.gender = cleanGender(raw.gender, def.gender);
    def.sort = cleanSort(raw.sort, def.sort);
    def.limit = cleanLimit(raw.limit, def.limit);
  } else if (type === 'focus') {
    def.title = cleanStr(raw.title, def.title, 80);
    def.mode = raw.mode === 'custom' ? 'custom' : 'auto';
    if (raw.gender_scope && ['women', 'men'].includes(raw.gender_scope)) def.gender_scope = raw.gender_scope;
    if (Array.isArray(raw.tabs)) {
      const tabs = raw.tabs
        .slice(0, 12)
        .map((t, ti) => {
          if (!t || typeof t !== 'object') return null;
          const label = cleanStr(t.label, '', 50);
          if (!label) return null;
          return {
            id: cleanStr(t.id, `tab_${ti + 1}`, 32) || `tab_${ti + 1}`,
            label,
            source: cleanSource(t.source, 'all'),
            gender: cleanGender(t.gender, 'all'),
            sort: cleanSort(t.sort, 'featured'),
            limit: cleanLimit(t.limit, 8),
            feature_img: safeUrlOrData(t.feature_img, ''),
          };
        })
        .filter(Boolean);
      if (tabs.length) def.tabs = tabs;
    }
  } else if (type === 'promo_strip') {
    def.eyebrow = cleanStr(raw.eyebrow, def.eyebrow, 60);
    def.title = cleanStr(raw.title, def.title, 140);
    def.text = cleanStr(raw.text, def.text, 240);
    def.cta_label = cleanStr(raw.cta_label, def.cta_label, 48);
    def.cta_href = safeHref(raw.cta_href, def.cta_href);
    def.tone = ['sand', 'ink', 'paper'].includes(raw.tone) ? raw.tone : 'sand';
  }
  return def;
}

function migrateLegacyHomeBlocks(raw) {
  const order = Array.isArray(raw.section_order) ? raw.section_order : STOREFRONT_SECTIONS;
  const fullOrder = [...new Set([...order.filter((s) => STOREFRONT_SECTIONS.includes(s)), ...STOREFRONT_SECTIONS])];
  const map = {
    hero: normalizeBlock({ ...(raw.hero || {}), id: 'home_hero', type: 'hero' }),
    collections: normalizeBlock({ ...(raw.collections || {}), id: 'home_collections', type: 'collections' }),
    featured_rail: normalizeBlock({ ...(raw.featured_rail || {}), id: 'home_featured_rail', type: 'product_rail' }),
    campaign_drop: normalizeBlock({ ...(raw.campaign_drop || {}), id: 'home_campaign_drop', type: 'campaign_drop' }),
    focus: normalizeBlock({ ...(raw.focus || {}), id: 'home_focus', type: 'focus' }),
  };
  return fullOrder.map((k) => map[k]).filter(Boolean);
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

  if (raw.pages && typeof raw.pages === 'object') {
    ['home', 'women', 'men'].forEach((pageKey) => {
      if (Array.isArray(raw.pages[pageKey])) {
        const blocks = raw.pages[pageKey].slice(0, 24).map((b, i) => normalizeBlock(b, i)).filter(Boolean);
        base.pages[pageKey] = blocks;
      }
    });
  } else if (Array.isArray(raw.blocks)) {
    base.pages.home = raw.blocks.slice(0, 24).map((b, i) => normalizeBlock(b, i)).filter(Boolean);
  } else if (raw.hero || raw.collections || raw.featured_rail || raw.campaign_drop || raw.focus || raw.section_order) {
    base.pages.home = migrateLegacyHomeBlocks(raw);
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
