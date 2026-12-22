/**
 * Shared storefront flexible layout defaults, block factories, normalizer, scheduler, and D1 helpers.
 * Supports Tiers 1, 2, and 3:
 *  - 11 ACF-style flexible block types (hero, video_hero, collections, product_rail, campaign_drop,
 *    focus, promo_strip, marquee, split_lookbook, editorial_grid, faq_notice)
 *  - Scheduled campaigns/blocks/presets (start_at, end_at) + live countdown timers (countdown_end)
 *  - Hand-picked product curation (source: 'manual', product_ids[])
 *  - Separate desktop (img) and mobile (mobile_img) banner assets
 *  - Global header_nav, facts strip, footer columns/newsletter/legal, default seo, and custom_pages (/campaign/<slug>)
 */
import { sanitizeString } from './validation.js';
import siteDefaults from '../../data/catalog/site.json' with { type: 'json' };
import shippingDefaults from '../../data/shipping-rates.json' with { type: 'json' };
import { DEFAULT_SIZE_GUIDES } from '../../src/data/size-guides.js';

export const STOREFRONT_BLOCK_TYPES = [
  'hero',
  'video_hero',
  'category_strip',
  'category_rail',
  'collections',
  'product_rail',
  'campaign_drop',
  'focus',
  'promo_strip',
  'marquee',
  'split_lookbook',
  'editorial_grid',
  'faq_notice',
  'bento_mosaic',
  'atelier_manifesto',
  'lookbook_hotspot',
  'sticky_story',
  'compare_slider',
  'product_spotlight',
  'collage_triptych',
  'stats_press',
  'video_reel_grid',
  'newsletter_banner',
  'dual_banner',
  'tabbed_showcase',
  'editorial_spread',
  'bundle_builder',
  'asymmetric_masonry',
  'trust_guarantees',
  'scroll_chapters',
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

function safeVideoUrl(val, fallback = '') {
  const s = typeof val === 'string' ? val.trim() : '';
  if (!s) return fallback;
  if (s.startsWith('/') && !s.startsWith('//')) return s.slice(0, 500);
  if (/^https?:\/\//i.test(s)) return s.slice(0, 500);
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

function cleanDateTime(val) {
  const s = typeof val === 'string' ? val.trim() : '';
  if (!s) return '';
  const ts = Date.parse(s);
  return Number.isFinite(ts) ? new Date(ts).toISOString() : '';
}

export function slugifyCampaignSlug(val) {
  return String(val || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function cleanSource(val, fallback = 'new-in') {
  const s = sanitizeString(String(val || ''), 60).trim();
  if (!s) return fallback;
  if (
    s === 'new-in' ||
    s === 'all' ||
    s === 'manual' ||
    /^category:[a-z0-9-]+$/i.test(s) ||
    /^badge:[a-z0-9 -]+$/i.test(s)
  ) {
    return s;
  }
  return fallback;
}

function cleanProductIds(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const id of raw.slice(0, 24)) {
    const s = sanitizeString(String(id || ''), 48).trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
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

export function isWithinSchedule(item, nowMs = Date.now()) {
  if (!item || item.enabled === false) return false;
  if (item.start_at) {
    const s = Date.parse(item.start_at);
    if (Number.isFinite(s) && nowMs < s) return false;
  }
  if (item.end_at) {
    const e = Date.parse(item.end_at);
    if (Number.isFinite(e) && nowMs > e) return false;
  }
  return true;
}

export function createDefaultBlock(type, id = '') {
  const uid = id || `${type}_${Date.now().toString(36)}`;
  if (type === 'hero') {
    return {
      id: uid,
      type: 'hero',
      enabled: true,
      start_at: '',
      end_at: '',
      mode: 'single',
      autoplay_ms: 5500,
      img: '/images/look/banner-runway.jpg',
      mobile_img: '',
      alt: 'Two models in handloom linen on a sunlit runway',
      kicker: 'Spring / Summer — The Handloom Edit',
      title: 'Wear the slow made',
      lede: 'Handloom linen, natural dyes and small runs, made close to home in Pakistan.',
      cta1_label: 'Shop Women',
      cta1_href: '/women',
      cta2_label: 'Shop Men',
      cta2_href: '/men',
      slides: [],
    };
  }
  if (type === 'video_hero') {
    return {
      id: uid,
      type: 'video_hero',
      enabled: true,
      start_at: '',
      end_at: '',
      video_url: '',
      poster_img: '/images/look/banner-runway.jpg',
      mobile_img: '',
      kicker: 'Runway Film',
      title: 'Movement in Natural Fibre',
      lede: 'Muted motion from our seasonal studio presentation.',
      cta1_label: 'Explore Drop',
      cta1_href: '/shop',
      cta2_label: '',
      cta2_href: '',
    };
  }
  if (type === 'category_strip') {
    return {
      id: uid,
      type: 'category_strip',
      enabled: true,
      start_at: '',
      end_at: '',
      gender: 'women',
      include_new_in: true,
    };
  }
  if (type === 'collections') {
    return {
      id: uid,
      type: 'collections',
      enabled: true,
      start_at: '',
      end_at: '',
      items: [
        {
          id: 'c1',
          kicker: 'Women',
          title: 'Dresses & Kurtas',
          href: '/women/dresses',
          img1: '/images/garments/w-dress-clay.jpg',
          img2: '/images/garments/w-kurta-ivory.jpg',
          alt: 'Women dresses and kurtas',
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
      start_at: '',
      end_at: '',
      kicker: 'Fresh off the loom',
      title: 'New in',
      link_label: 'View all',
      link_href: '/women/new-in',
      source: 'new-in',
      product_ids: [],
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
      start_at: '',
      end_at: '',
      img: '/images/look/denim-drop-banner.jpg',
      mobile_img: '',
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
      product_ids: [],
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
      start_at: '',
      end_at: '',
      title: 'Categories in Focus',
      mode: 'auto',
      tabs: [
        { id: 'tab_new', label: 'New Arrivals', source: 'new-in', product_ids: [], gender: 'all', sort: 'featured', limit: 8, feature_img: '/images/look/banner-runway.jpg' },
        { id: 'tab_sale', label: 'On Sale', source: 'badge:SALE', product_ids: [], gender: 'all', sort: 'featured', limit: 8, feature_img: '/images/garments/w-dress-clay.jpg' },
        { id: 'tab_dresses', label: 'Dresses & Kurtas', source: 'category:dresses', product_ids: [], gender: 'women', sort: 'featured', limit: 8, feature_img: '/images/garments/w-kurta-ivory.jpg' },
      ],
    };
  }
  if (type === 'promo_strip') {
    return {
      id: uid,
      type: 'promo_strip',
      enabled: true,
      start_at: '',
      end_at: '',
      countdown_end: '',
      eyebrow: 'Limited Season',
      title: 'Complimentary Express Delivery on Orders Over PKR 10,000',
      text: 'Small-batch handloom pieces, dispatched across Pakistan in 2 days.',
      cta_label: 'Shop the edit',
      cta_href: '/shop',
      tone: 'sand',
    };
  }
  if (type === 'marquee') {
    return {
      id: uid,
      type: 'marquee',
      enabled: true,
      start_at: '',
      end_at: '',
      items: ['Slow made in Pakistan', 'Handwoven', 'Natural dyes', 'Fair wages', 'Small runs'],
      tone: 'ink',
    };
  }
  if (type === 'split_lookbook') {
    return {
      id: uid,
      type: 'split_lookbook',
      enabled: true,
      start_at: '',
      end_at: '',
      img: '/images/look/banner-runway.jpg',
      alt: 'Shop the look',
      kicker: 'Shop the Look',
      title: 'The Sunlit Linen Edit',
      text: 'Pair breathable handloom separates crafted for warm Pakistani afternoons.',
      cta_label: 'View all pieces',
      cta_href: '/shop',
      source: 'new-in',
      product_ids: [],
      gender: 'all',
      sort: 'featured',
      limit: 4,
      align: 'left',
    };
  }
  if (type === 'editorial_grid') {
    return {
      id: uid,
      type: 'editorial_grid',
      enabled: true,
      start_at: '',
      end_at: '',
      heading: 'Seasonal Stories',
      columns: 3,
      cards: [
        { id: 'eg1', img: '/images/garments/w-dress-clay.jpg', kicker: 'Edit 01', title: 'Natural Dye Dresses', href: '/women/dresses' },
        { id: 'eg2', img: '/images/garments/m-kurta-indigo.jpg', kicker: 'Edit 02', title: 'Artisanal Menswear', href: '/men/shirts' },
        { id: 'eg3', img: '/images/look/denim-drop-banner.jpg', kicker: 'Edit 03', title: 'Indigo & Denim', href: '/women/denim' },
      ],
    };
  }
  if (type === 'faq_notice') {
    return {
      id: uid,
      type: 'faq_notice',
      enabled: true,
      start_at: '',
      end_at: '',
      kicker: 'Dispatch & Care',
      title: 'Good to know before you order',
      items: [
        { q: 'How fast do you dispatch across Pakistan?', a: 'Orders are packed and dispatched within 2 working days via TCS courier (2–7 days delivery depending on city).' },
        { q: 'What is your return & exchange window?', a: 'Unused items with original tags can be returned or exchanged within 7 days of delivery.' },
      ],
    };
  }
  if (type === 'category_rail') {
    return {
      id: uid,
      type: 'category_rail',
      enabled: true,
      start_at: '',
      end_at: '',
      mode: 'custom',
      gender: 'men',
      include_new_in: false,
      kicker: '',
      heading: '',
      columns: 6,
      label_style: 'center-overlay',
      cards: [
        { id: 'cr1', label: 'T-Shirts', href: '/men/shirts', img: '/images/garments/m-crew-charcoal.jpg' },
        { id: 'cr2', label: 'Polos', href: '/men/shirts', img: '/images/garments/m-shirt-slate.jpg' },
        { id: 'cr3', label: 'Shirts', href: '/men/shirts', img: '/images/garments/m-kurta-indigo.jpg' },
        { id: 'cr4', label: 'Denim', href: '/men/denim', img: '/images/garments/m-denim-overshirt-indigo.jpg' },
        { id: 'cr5', label: 'Knitwear', href: '/men/knitwear', img: '/images/garments/m-denim-relaxed-mid.jpg' },
        { id: 'cr6', label: 'Outerwear', href: '/men/footwear', img: '/images/garments/m-denim-slim-black.jpg' },
      ],
    };
  }
  if (type === 'bento_mosaic') {
    return {
      id: uid,
      type: 'bento_mosaic',
      enabled: true,
      start_at: '',
      end_at: '',
      kicker: 'Curated Worlds',
      heading: 'The Season in Texture',
      tiles: [
        { id: 'bm1', kicker: 'Capsule 01', title: 'Sunlit Linen Dresses', tag: 'New Season', href: '/women/dresses', img: '/images/garments/w-dress-clay.jpg' },
        { id: 'bm2', kicker: 'Tailoring', title: 'Indigo Kurtas', tag: 'Handloom', href: '/men/shirts', img: '/images/garments/m-kurta-indigo.jpg' },
        { id: 'bm3', kicker: 'Denim', title: 'Selvedge Indigo', tag: 'Archive', href: '/women/denim', img: '/images/look/denim-drop-banner.jpg' },
        { id: 'bm4', kicker: 'Layering', title: 'Sand Outerwear', tag: 'Limited', href: '/women/outerwear', img: '/images/garments/w-coat-sand.jpg' },
        { id: 'bm5', kicker: 'Footwear', title: 'Handcrafted Mules', tag: 'Leather', href: '/women/footwear', img: '/images/garments/w-footwear-mule-tan.jpg' },
      ],
    };
  }
  if (type === 'atelier_manifesto') {
    return {
      id: uid,
      type: 'atelier_manifesto',
      enabled: true,
      start_at: '',
      end_at: '',
      eyebrow: 'The Atelier Philosophy',
      headline: 'Woven slowly for warm climates, natural skin and long wear.',
      emphasis: 'natural skin',
      body: 'Every garment begins on regional looms across Pakistan using breathable cottons, raw silks and low-impact dyes in small numbered runs.',
      cta_label: 'Read Our Craft Story',
      cta_href: '/sustainability',
      tone: 'paper',
      pillars: [
        { num: '01', title: 'Regional Looms', detail: 'Handwoven and small-mill textiles sourced directly from artisan clusters.' },
        { num: '02', title: 'Natural Dyes', detail: 'Earthy indigo, clay and botanical washes without harsh bleaches.' },
        { num: '03', title: 'Small Batches', detail: 'Numbered seasonal drops to eliminate deadstock and overproduction.' },
      ],
    };
  }
  if (type === 'lookbook_hotspot') {
    return {
      id: uid,
      type: 'lookbook_hotspot',
      enabled: true,
      start_at: '',
      end_at: '',
      kicker: 'Shop the Look',
      title: 'Click a dot to inspect each garment',
      subtitle: 'Styled directly from our latest runway capsule.',
      img: '/images/look/banner-runway.jpg',
      spots: [
        { id: 'sp1', x: 34, y: 42, label: 'Clay Wrap Dress', price: 'PKR 12,800', href: '/women/dresses', img: '/images/garments/w-dress-clay.jpg' },
        { id: 'sp2', x: 64, y: 36, label: 'Ivory Handloom Kurta', price: 'PKR 9,400', href: '/women/dresses', img: '/images/garments/w-kurta-ivory.jpg' },
        { id: 'sp3', x: 36, y: 78, label: 'Tan Leather Mule', price: 'PKR 8,900', href: '/women/footwear', img: '/images/garments/w-footwear-mule-tan.jpg' },
      ],
    };
  }
  if (type === 'sticky_story') {
    return {
      id: uid,
      type: 'sticky_story',
      enabled: true,
      start_at: '',
      end_at: '',
      kicker: 'Editorial Chapter',
      title: 'Dressed for golden hour',
      body: 'Fluid silhouettes cut generously from single-origin khaddar, crisp poplin and raw silk — photographed between Lahore courtyards and coastal dusk.',
      cta_label: 'Explore the Edit',
      cta_href: '/women/new-in',
      frames: [
        { id: 'sf1', img: '/images/look/hero-women.jpg', caption: 'Look 01 — Sunlit Raw Silk' },
        { id: 'sf2', img: '/images/garments/w-coat-sand.jpg', caption: 'Look 02 — Sand Linen Layering' },
        { id: 'sf3', img: '/images/garments/w-cardigan-olive.jpg', caption: 'Look 03 — Olive Hand-Knit' },
      ],
    };
  }
  if (type === 'compare_slider') {
    return {
      id: uid,
      type: 'compare_slider',
      enabled: true,
      start_at: '',
      end_at: '',
      kicker: 'Craft & Styling',
      title: 'From Studio Palette to Indigo Drop',
      subtitle: 'Drag the divider across to compare two seasonal expressions.',
      left_label: 'Womenswear Edit',
      left_img: '/images/look/hero-women.jpg',
      right_label: 'Menswear Edit',
      right_img: '/images/look/hero-men.jpg',
      initial_pct: 50,
    };
  }
  if (type === 'product_spotlight') {
    return {
      id: uid,
      type: 'product_spotlight',
      enabled: true,
      start_at: '',
      end_at: '',
      kicker: 'Flagship Piece',
      title: 'Wrap Dress in Sun-Baked Clay',
      subtitle: 'Hand-spun organic cotton slub, vegetable dyed in small vats and finished with French seams.',
      price_text: 'PKR 12,800',
      badge: 'LIMITED',
      img_main: '/images/garments/w-dress-clay.jpg',
      img_detail: '/images/garments/w-kurta-ivory.jpg',
      cta_label: 'Shop Flagship Piece',
      cta_href: '/women/dresses',
      specs: ['100% Handloom Cotton', 'Botanical Clay Dye', 'Made in Lahore'],
    };
  }
  if (type === 'collage_triptych') {
    return {
      id: uid,
      type: 'collage_triptych',
      enabled: true,
      start_at: '',
      end_at: '',
      kicker: 'Lookbook Triptych',
      heading: 'Three Silhouettes of Summer',
      frames: [
        { id: 'ct1', caption: '01 · Clay Linen', title: 'Dresses', href: '/women/dresses', img: '/images/garments/w-dress-clay.jpg' },
        { id: 'ct2', caption: '02 · Indigo Weave', title: 'Selvedge', href: '/women/denim', img: '/images/garments/w-denim-wide-indigo.jpg' },
        { id: 'ct3', caption: '03 · Slate Cotton', title: 'Tailoring', href: '/men/shirts', img: '/images/garments/m-shirt-slate.jpg' },
      ],
    };
  }
  if (type === 'stats_press') {
    return {
      id: uid,
      type: 'stats_press',
      enabled: true,
      start_at: '',
      end_at: '',
      kicker: 'Notes & Recognition',
      heading: 'Built with provenance, worn every day',
      tone: 'sand',
      items: [
        { stat: '100%', label: 'Natural Fibres', note: 'Cotton, silk, wool & linen only' },
        { stat: '48 hrs', label: 'Dispatch Window', note: 'Tracked delivery across Pakistan' },
        { stat: '“Quiet luxury”', label: 'Editorial Feature', note: 'Slow-made South Asian silhouettes' },
        { stat: '7 Days', label: 'Easy Exchanges', note: 'Hassle-free returns & size swaps' },
      ],
    };
  }
  if (type === 'video_reel_grid') {
    return {
      id: uid,
      type: 'video_reel_grid',
      enabled: true,
      start_at: '',
      end_at: '',
      kicker: 'In Motion',
      heading: 'Atelier Reels & Movement',
      reels: [
        { id: 'vr1', title: 'Runway Walk', tag: 'Women', href: '/women/dresses', poster: '/images/look/hero-women.jpg', video_url: '' },
        { id: 'vr2', title: 'Indigo Vat Dye', tag: 'Denim', href: '/women/denim', poster: '/images/look/denim-drop-banner.jpg', video_url: '' },
        { id: 'vr3', title: 'Menswear Drape', tag: 'Men', href: '/men/shirts', poster: '/images/look/hero-men.jpg', video_url: '' },
        { id: 'vr4', title: 'Leather Craft', tag: 'Footwear', href: '/women/footwear', poster: '/images/look/footwear-women.jpg', video_url: '' },
      ],
    };
  }
  if (type === 'newsletter_banner') {
    return {
      id: uid,
      type: 'newsletter_banner',
      enabled: true,
      start_at: '',
      end_at: '',
      kicker: 'Private Dispatch',
      title: 'Early access to numbered seasonal drops.',
      subtitle: 'Join our journal list for private previews, restock alerts and atelier essays — sent sparingly.',
      cta_label: 'Join the List',
      img: '/images/look/banner-runway.jpg',
      tone: 'ink',
    };
  }
  if (type === 'dual_banner') {
    return {
      id: uid,
      type: 'dual_banner',
      enabled: true,
      start_at: '',
      end_at: '',
      left_kicker: 'Womenswear',
      left_title: 'Women’s Collection',
      left_cta: 'Shop Women',
      left_href: '/women',
      left_img: '/images/look/hero-women.jpg',
      right_kicker: 'Menswear',
      right_title: 'Men’s Collection',
      right_cta: 'Shop Men',
      right_href: '/men',
      right_img: '/images/look/hero-men.jpg',
    };
  }
  if (type === 'tabbed_showcase') {
    return {
      id: uid,
      type: 'tabbed_showcase',
      enabled: true,
      start_at: '',
      end_at: '',
      kicker: 'Curated Capsules',
      heading: 'Shop by Mood',
      tabs: [
        {
          id: 'ts1',
          label: 'New Arrivals',
          cta_label: 'Explore New In',
          cta_href: '/women/new-in',
          cards: [
            { title: 'Clay Handloom Dress', price: 'PKR 12,800', href: '/women/dresses', img: '/images/garments/w-dress-clay.jpg' },
            { title: 'Ivory Everyday Kurta', price: 'PKR 9,400', href: '/women/kurtas', img: '/images/garments/w-kurta-ivory.jpg' },
            { title: 'Indigo Relaxed Shirt', price: 'PKR 8,200', href: '/men/shirts', img: '/images/garments/m-kurta-indigo.jpg' },
            { title: 'Sand Trench Coat', price: 'PKR 18,500', href: '/women/outerwear', img: '/images/garments/w-coat-sand.jpg' },
          ],
        },
        {
          id: 'ts2',
          label: 'Linen & Cotton',
          cta_label: 'Shop Linen',
          cta_href: '/shop',
          cards: [
            { title: 'Slate Linen Shirt', price: 'PKR 7,900', href: '/men/shirts', img: '/images/garments/m-shirt-slate.jpg' },
            { title: 'Olive Handloom Cardigan', price: 'PKR 11,200', href: '/women/knitwear', img: '/images/garments/w-cardigan-olive.jpg' },
            { title: 'Wide Indigo Denim', price: 'PKR 10,500', href: '/women/denim', img: '/images/garments/w-denim-wide-indigo.jpg' },
            { title: 'Oat Canvas Sneaker', price: 'PKR 11,900', href: '/women/footwear', img: '/images/garments/w-footwear-sneaker-oat.jpg' },
          ],
        },
        {
          id: 'ts3',
          label: 'Footwear & Craft',
          cta_label: 'View Footwear',
          cta_href: '/women/footwear',
          cards: [
            { title: 'Tan Leather Mule', price: 'PKR 13,500', href: '/women/footwear', img: '/images/garments/w-footwear-mule-tan.jpg' },
            { title: 'Brown Suede Derby', price: 'PKR 15,200', href: '/men/footwear', img: '/images/garments/m-footwear-derby-brown.jpg' },
            { title: 'Navy Hand-Stitched Loafer', price: 'PKR 14,800', href: '/men/footwear', img: '/images/garments/m-footwear-loafer-navy.jpg' },
            { title: 'Black Ankle Boot', price: 'PKR 16,900', href: '/women/footwear', img: '/images/garments/w-footwear-boot-black.jpg' },
          ],
        },
      ],
    };
  }
  if (type === 'editorial_spread') {
    return {
      id: uid,
      type: 'editorial_spread',
      enabled: true,
      start_at: '',
      end_at: '',
      spread_num: '01 / THE SPREAD',
      align: 'left',
      kicker: 'Styling Notes',
      title: 'Why unbleached cotton softens with every season',
      notes: 'Cut slightly generous through the shoulder so air circulates in warm weather. Pair raw-edge textures with structured leather footwear for effortless day-to-evening balance.',
      img: '/images/look/hero-women.jpg',
      pieces: [
        { label: 'Ivory Handloom Kurta', detail: '100% Unbleached Cotton', price: 'PKR 9,400', href: '/women/kurtas' },
        { label: 'Wide Leg Indigo Denim', detail: '12oz Selvedge Weave', price: 'PKR 10,500', href: '/women/denim' },
        { label: 'Tan Hand-Lasted Mule', detail: 'Vegetable-Tanned Leather', price: 'PKR 13,500', href: '/women/footwear' },
      ],
    };
  }
  if (type === 'bundle_builder') {
    return {
      id: uid,
      type: 'bundle_builder',
      enabled: true,
      start_at: '',
      end_at: '',
      kicker: 'Complete the Look',
      heading: 'The Weekend Linen Uniform',
      subtitle: 'Pair three slow-made staples worn together across every season.',
      savings_badge: 'Curated 3-Piece Edit',
      hero_img: '/images/look/hero-men.jpg',
      cta_label: 'Shop This Edit',
      cta_href: '/men/shirts',
      pieces: [
        { label: 'Slate Handloom Shirt', meta: 'Breathable 2-ply cotton', price: 'PKR 7,900', href: '/men/shirts', img: '/images/garments/m-shirt-slate.jpg' },
        { label: 'Relaxed Mid-Wash Denim', meta: 'Straight tapered cut', price: 'PKR 10,800', href: '/men/denim', img: '/images/garments/m-denim-relaxed-mid.jpg' },
        { label: 'Stone Suede Sneaker', meta: 'Hand-stitched sole', price: 'PKR 13,400', href: '/men/footwear', img: '/images/garments/m-footwear-sneaker-stone.jpg' },
      ],
    };
  }
  if (type === 'asymmetric_masonry') {
    return {
      id: uid,
      type: 'asymmetric_masonry',
      enabled: true,
      start_at: '',
      end_at: '',
      kicker: 'Visual Archive',
      heading: 'From the Studio Pinboard',
      tiles: [
        { id: 'am1', kicker: 'Look 01', title: 'Clay Linen Silhouette', tag: 'Shop Dresses', href: '/women/dresses', img: '/images/garments/w-dress-clay.jpg', ratio: 'tall' },
        { id: 'am2', kicker: 'Look 02', title: 'Indigo Overshirt', tag: 'Menswear', href: '/men/denim', img: '/images/garments/m-denim-overshirt-indigo.jpg', ratio: 'square' },
        { id: 'am3', kicker: 'Look 03', title: 'Sand Layering Coat', tag: 'Outerwear', href: '/women/outerwear', img: '/images/garments/w-coat-sand.jpg', ratio: 'tall' },
        { id: 'am4', kicker: 'Look 04', title: 'Barrel Stone Denim', tag: 'New Cut', href: '/women/denim', img: '/images/garments/w-denim-barrel-stone.jpg', ratio: 'square' },
        { id: 'am5', kicker: 'Look 05', title: 'Tan Leather Mules', tag: 'Footwear', href: '/women/footwear', img: '/images/garments/w-footwear-mule-tan.jpg', ratio: 'wide' },
        { id: 'am6', kicker: 'Look 06', title: 'Charcoal Crew Knit', tag: 'Knitwear', href: '/men/knitwear', img: '/images/garments/m-crew-charcoal.jpg', ratio: 'tall' },
      ],
    };
  }
  if (type === 'trust_guarantees') {
    return {
      id: uid,
      type: 'trust_guarantees',
      enabled: true,
      start_at: '',
      end_at: '',
      kicker: 'The AASRA Standard',
      heading: 'Made slowly. Delivered with care.',
      tone: 'paper',
      items: [
        { icon: 'truck', title: '48-Hour Dispatch', detail: 'Tracked delivery across Pakistan with free shipping over PKR 10,000.', href: '/shipping' },
        { icon: 'refresh', title: '7-Day Easy Exchanges', detail: 'Simple size swaps or returns within 7 days of receiving your order.', href: '/return-policy' },
        { icon: 'leaf', title: '100% Natural Fibres', detail: 'Small-batch handloom cotton, pure linen, silk and vegetable-dyed cloth.', href: '/responsibility' },
        { icon: 'shield', title: 'Secure Checkout', detail: 'Cash on Delivery & Safepay card/wallet payments protected end-to-end.', href: '/faq' },
      ],
    };
  }
  if (type === 'scroll_chapters') {
    return {
      id: uid,
      type: 'scroll_chapters',
      enabled: true,
      start_at: '',
      end_at: '',
      kicker: 'Collection Chapters',
      heading: 'Three Stages of Craft',
      chapters: [
        { num: '01', title: 'The Loom', subtitle: 'Hand-spun threads in rural workshops', body: 'Every yard begins on wooden shuttle looms where slight slubs and variations remain intact — giving the cloth its unmistakable drape.', cta_label: 'Read Our Journal', cta_href: '/journal/the-dhurrie', img: '/images/look/banner-runway.jpg' },
        { num: '02', title: 'Natural Dye Vats', subtitle: 'Earth pigments, indigo & walnut husk', body: 'Small dye batches create muted, calm tones that age gracefully rather than fading harshly under harsh chemical bleaches.', cta_label: 'Explore Dresses', cta_href: '/women/dresses', img: '/images/look/hero-women.jpg' },
        { num: '03', title: 'Slow Tailoring', subtitle: 'French seams & horn buttons', body: 'Finished in single-tailor rooms with reinforced seams and breathable linings built to outlast seasonal trends.', cta_label: 'Explore Menswear', cta_href: '/men/shirts', img: '/images/look/hero-men.jpg' },
      ],
    };
  }
  return null;
}

const DEFAULT_HOME_BLOCKS = [
  createDefaultBlock('hero', 'home_hero'),
  createDefaultBlock('collections', 'home_collections'),
  createDefaultBlock('product_rail', 'home_featured_rail'),
  createDefaultBlock('campaign_drop', 'home_campaign_drop'),
  createDefaultBlock('focus', 'home_focus'),
];

const DEFAULT_WOMEN_BLOCKS = [
  {
    ...createDefaultBlock('hero', 'women_hero'),
    mode: 'slider',
    autoplay_ms: 5500,
    transition: 'fade',
    transition_ms: 850,
    img: '/images/look/hero-women.jpg',
    alt: 'Women — The Handloom Edit',
    kicker: 'Women',
    title: 'Handwoven, in natural shades',
    lede: 'Dresses, kurtas, denim and knitwear in handloom cotton, silk and linen.',
    cta1_label: 'Shop New In',
    cta1_href: '/women/new-in',
    cta2_label: 'Dresses & Kurtas',
    cta2_href: '/women/dresses',
    slides: [
      {
        id: 'w_slide_1',
        img: '/images/look/hero-women.jpg',
        mobile_img: '',
        alt: 'Women — The Handloom Edit',
        kicker: 'Women',
        title: 'Handwoven, in natural shades',
        lede: 'Dresses, kurtas, denim and knitwear in handloom cotton, silk and linen.',
        cta1_label: 'Shop New In',
        cta1_href: '/women/new-in',
        cta2_label: 'Dresses & Kurtas',
        cta2_href: '/women/dresses',
      },
      {
        id: 'w_slide_2',
        img: '/images/look/banner-runway.jpg',
        mobile_img: '',
        alt: 'Spring Summer runway campaign',
        kicker: 'The Campaign',
        title: 'Spring / Summer Atelier',
        lede: 'Breathable handloom cottons, natural indigo and slow-crafted silhouettes.',
        cta1_label: 'Explore Dresses',
        cta1_href: '/women/dresses',
        cta2_label: 'Outerwear',
        cta2_href: '/women/outerwear',
      },
      {
        id: 'w_slide_3',
        img: '/images/look/denim-drop-banner.jpg',
        mobile_img: '',
        alt: 'Women Indigo & Selvedge Denim',
        kicker: 'Denim Capsule',
        title: 'Natural Indigo & Selvedge',
        lede: 'Relaxed wide-leg cuts woven for Pakistani summers.',
        cta1_label: 'Shop Denim',
        cta1_href: '/women/denim',
        cta2_label: 'Shop All Women',
        cta2_href: '/women/new-in',
      },
    ],
  },
  {
    ...createDefaultBlock('category_strip', 'women_strip'),
    gender: 'women',
    include_new_in: true,
  },
  {
    ...createDefaultBlock('collections', 'women_collections'),
    items: [
      { id: 'wc1', kicker: 'Women', title: 'Dresses & Kurtas', href: '/women/dresses', img1: '/images/garments/w-dress-clay.jpg', img2: '/images/garments/w-kurta-ivory.jpg', alt: 'Dresses and kurtas', enabled: true },
      { id: 'wc2', kicker: 'Women', title: 'Outerwear & Shawls', href: '/women/outerwear', img1: '/images/garments/w-coat-sand.jpg', img2: '/images/garments/w-cardigan-olive.jpg', alt: 'Outerwear and shawls', enabled: true },
    ],
  },
  {
    ...createDefaultBlock('product_rail', 'women_rail'),
    kicker: 'Women',
    title: 'New in for Women',
    link_label: 'View all',
    link_href: '/women/new-in',
    source: 'new-in',
    gender: 'women',
    sort: 'featured',
    limit: 6,
  },
  {
    ...createDefaultBlock('campaign_drop', 'women_denim'),
    kicker: 'Women · Denim',
    title: "Women's Denim Drop",
    cta1_label: 'Shop Denim',
    cta1_href: '/women/denim',
    cta2_label: 'Shop All Women',
    cta2_href: '/women/new-in',
    rail_kicker: 'Denim',
    rail_title: 'Indigo & selvedge',
    rail_link_label: 'View all',
    rail_link_href: '/women/denim',
    source: 'category:denim',
    gender: 'women',
    limit: 6,
  },
  {
    ...createDefaultBlock('campaign_drop', 'women_footwear'),
    img: '/images/look/footwear-women.jpg',
    alt: 'Handcrafted women leather footwear',
    kicker: 'Footwear',
    title: 'Footwear',
    cta1_label: 'Shop footwear',
    cta1_href: '/women/footwear',
    cta2_label: '',
    cta2_href: '',
    rail_kicker: 'Footwear',
    rail_title: 'Shop the pairs',
    rail_link_label: 'View all',
    rail_link_href: '/women/footwear',
    source: 'category:footwear',
    gender: 'women',
    limit: 6,
  },
  {
    ...createDefaultBlock('focus', 'women_focus'),
    title: 'Categories in Focus',
    mode: 'custom',
    tabs: [
      { id: 'wf_new', label: 'New Arrivals', source: 'new-in', product_ids: [], gender: 'women', sort: 'featured', limit: 8, feature_img: '/images/look/hero-women.jpg' },
      { id: 'wf_dresses', label: 'Dresses & Kurtas', source: 'category:dresses', product_ids: [], gender: 'women', sort: 'featured', limit: 8, feature_img: '/images/garments/w-dress-clay.jpg' },
      { id: 'wf_sale', label: 'On Sale', source: 'badge:SALE', product_ids: [], gender: 'women', sort: 'featured', limit: 8, feature_img: '/images/garments/w-kurta-ivory.jpg' },
    ],
  },
];

const DEFAULT_MEN_BLOCKS = [
  {
    ...createDefaultBlock('hero', 'men_hero'),
    mode: 'slider',
    autoplay_ms: 5500,
    transition: 'fade',
    transition_ms: 850,
    img: '/images/look/hero-men.jpg',
    alt: 'Men — The Handloom Edit',
    kicker: 'Men',
    title: 'Easy tailoring, woven slow',
    lede: 'Workwear shirts, kurtas, denim and merino-cotton knitwear made in Pakistan.',
    cta1_label: 'Shop New In',
    cta1_href: '/men/new-in',
    cta2_label: 'Shirts & Kurtas',
    cta2_href: '/men/shirts',
    slides: [
      {
        id: 'm_slide_1',
        img: '/images/look/hero-men.jpg',
        mobile_img: '',
        alt: 'Men — The Handloom Edit',
        kicker: 'Men',
        title: 'Easy tailoring, woven slow',
        lede: 'Workwear shirts, kurtas, denim and merino-cotton knitwear made in Pakistan.',
        cta1_label: 'Shop New In',
        cta1_href: '/men/new-in',
        cta2_label: 'Shirts & Kurtas',
        cta2_href: '/men/shirts',
      },
      {
        id: 'm_slide_2',
        img: '/images/look/banner-runway.jpg',
        mobile_img: '',
        alt: 'Spring Summer Menswear Edit',
        kicker: 'The Campaign',
        title: 'Quiet Menswear Atelier',
        lede: 'Small-batch handloom shirts and structured outerwear.',
        cta1_label: 'Explore Shirts',
        cta1_href: '/men/shirts',
        cta2_label: 'Knitwear',
        cta2_href: '/men/knitwear',
      },
      {
        id: 'm_slide_3',
        img: '/images/look/denim-drop-banner.jpg',
        mobile_img: '',
        alt: 'Men Indigo & Selvedge Denim',
        kicker: 'Denim Capsule',
        title: 'Indigo & Selvedge',
        lede: 'Relaxed straight-cut denim woven in natural indigo.',
        cta1_label: 'Shop Denim',
        cta1_href: '/men/denim',
        cta2_label: 'Shop All Men',
        cta2_href: '/men/new-in',
      },
    ],
  },
  {
    ...createDefaultBlock('category_strip', 'men_strip'),
    gender: 'men',
    include_new_in: true,
  },
  {
    ...createDefaultBlock('collections', 'men_collections'),
    items: [
      { id: 'mc1', kicker: 'Men', title: 'Shirts & Kurtas', href: '/men/shirts', img1: '/images/garments/m-shirt-slate.jpg', img2: '/images/garments/m-kurta-indigo.jpg', alt: 'Shirts and kurtas', enabled: true },
      { id: 'mc2', kicker: 'Men', title: 'Knitwear', href: '/men/knitwear', img1: '/images/garments/m-crew-charcoal.jpg', img2: '/images/garments/m-shirt-slate.jpg', alt: 'Knitwear', enabled: true },
    ],
  },
  {
    ...createDefaultBlock('product_rail', 'men_rail'),
    kicker: 'Men',
    title: 'New in for Men',
    link_label: 'View all',
    link_href: '/men/new-in',
    source: 'new-in',
    gender: 'men',
    sort: 'featured',
    limit: 6,
  },
  {
    ...createDefaultBlock('campaign_drop', 'men_denim'),
    kicker: 'Men · Denim',
    title: "Men's Denim Drop",
    cta1_label: 'Shop Denim',
    cta1_href: '/men/denim',
    cta2_label: 'Shop All Men',
    cta2_href: '/men/new-in',
    rail_kicker: 'Denim',
    rail_title: 'Indigo & selvedge',
    rail_link_label: 'View all',
    rail_link_href: '/men/denim',
    source: 'category:denim',
    gender: 'men',
    limit: 6,
  },
  {
    ...createDefaultBlock('campaign_drop', 'men_footwear'),
    img: '/images/look/footwear-men.jpg',
    alt: 'Handcrafted men leather footwear',
    kicker: 'Footwear',
    title: 'Footwear',
    cta1_label: 'Shop footwear',
    cta1_href: '/men/footwear',
    cta2_label: '',
    cta2_href: '',
    rail_kicker: 'Footwear',
    rail_title: 'Shop the pairs',
    rail_link_label: 'View all',
    rail_link_href: '/men/footwear',
    source: 'category:footwear',
    gender: 'men',
    limit: 6,
  },
  {
    ...createDefaultBlock('focus', 'men_focus'),
    title: 'Categories in Focus',
    mode: 'custom',
    tabs: [
      { id: 'mf_new', label: 'New Arrivals', source: 'new-in', product_ids: [], gender: 'men', sort: 'featured', limit: 8, feature_img: '/images/look/hero-men.jpg' },
      { id: 'mf_shirts', label: 'Shirts & Kurtas', source: 'category:shirts', product_ids: [], gender: 'men', sort: 'featured', limit: 8, feature_img: '/images/garments/m-kurta-indigo.jpg' },
      { id: 'mf_sale', label: 'On Sale', source: 'badge:SALE', product_ids: [], gender: 'men', sort: 'featured', limit: 8, feature_img: '/images/garments/m-crew-charcoal.jpg' },
    ],
  },
];

const SITE_DATA = siteDefaults?.default || siteDefaults;

export const DEFAULT_STOREFRONT_CONFIG = {
  announcement: {
    enabled: true,
    text: 'Free delivery on orders over PKR 20,000 · Dispatched across Pakistan in 2 days',
    href: '/women/new-in',
    start_at: '',
    end_at: '',
    countdown_end: '',
  },
  mega_feature: {
    img: '/images/look/banner-runway.jpg',
    kicker: 'The Spring Edit',
    title: 'Handwoven in Pakistan',
    href: '/women/new-in',
  },
  mega_secondary_feature: {
    img: '/images/garments/m-kurta-indigo.jpg',
    kicker: 'Craft Capsule',
    title: 'Indigo & Natural Dyes',
    href: '/men/shirts',
  },
  header_preset: 'atelier-center',
  mega_preset: 'editorial-split',
  footer_preset: 'monolith-mark',
  header_brand: 'AASRA',
  header_top_link: { label: 'New In', href: '/women/new-in' },
  header_nav: {
    women: (SITE_DATA?.nav?.women || []).map((l) => ({ label: l.label, href: l.href })),
    men: (SITE_DATA?.nav?.men || []).map((l) => ({ label: l.label, href: l.href })),
  },
  facts: [
    { title: 'Free delivery', detail: 'on orders over PKR 20,000' },
    { title: 'Dispatched in 2 days', detail: 'by TCS courier, 2–7 days by city' },
    { title: 'Returns within 7 days', detail: 'of delivery, unused and with tags' },
  ],
  footer: {
    columns: (SITE_DATA?.footer?.columns || []).map((col) => ({
      title: col.title,
      links: (col.links || []).map((l) => ({ label: l.label, href: l.href })),
    })),
    newsletter_title: 'Stay in touch',
    newsletter_copy: 'New work and small drops, a few times a year.',
    legal: SITE_DATA?.footer?.legal || '© AASRA. Made in Pakistan.',
    region_label: 'Pakistan · PKR',
    bottom_links: [
      { label: 'Privacy', href: '/privacy' },
      { label: 'Terms', href: '/terms' },
      { label: 'Shipping', href: '/shipping' },
    ],
  },
  contact: {
    email: 'orders@aasra.shop',
    hours: 'Mon–Sat, 11:00–19:00 PKT',
    location_note: 'AASRA Online Atelier · Nationwide Delivery across Pakistan',
    instagram_url: '',
    facebook_url: '',
    tiktok_url: '',
    youtube_url: '',
  },
  shipping: (() => {
    const sd = shippingDefaults?.default || shippingDefaults || {};
    return {
      free_shipping_threshold_pkr: Number(sd.free_shipping_threshold_pkr) || 20000,
      dispatch_time_days: Number(sd.dispatch_time_days) || 2,
      notes: sd.notes || 'All rates are per order, flat by city. Free shipping above the threshold. COD is not accepted.',
      estimator_enabled: true,
      estimator_title: 'Delivery Estimate',
      courier_prefix: 'Via',
      free_label: 'Complimentary shipping',
      threshold_template: 'Free over PKR {threshold}',
      arrival_template: 'Arrives in {days} business days',
      dispatch_template: 'Dispatched within {dispatch} days',
      rates: Array.isArray(sd.rates) ? sd.rates.map((r) => ({
        city: r.city,
        fee_pkr: Number(r.fee_pkr) || 0,
        estimated_days: r.estimated_days || '2-3',
        courier: r.courier || 'TCS',
      })) : [],
    };
  })(),
  seo: {
    default_title: 'AASRA — Wear the slow made',
    default_description: 'Handloom linen, natural dyes and small runs, made close to home in Pakistan.',
    og_image: '/images/look/banner-runway.jpg',
    og_site_name: 'AASRA',
    twitter_handle: '',
    google_site_verification: '',
    meta_domain_verification: '',
    ga4_id: '',
    meta_pixel_id: '',
    tiktok_pixel_id: '',
    indexnow_key: '',
  },
  concierge: {
    whatsapp_enabled: true,
    whatsapp_number: '',
    whatsapp_label: 'WhatsApp Help',
    whatsapp_prefill: 'Hi AASRA, I need help with sizing or an order.',
  },
  viewer_counter: {
    enabled: true,
    mode: 'both',
    min: 4,
    max: 14,
    window_sec: 180,
    label: '{count} people are viewing this right now',
  },
  sales_toast: {
    enabled: true,
    mode: 'both', // 'both' | 'live' | 'simulated'
    interval_sec: 22,
    duration_sec: 6,
    window_hours: 72,
    sim_min_mins: 0,
    sim_max_mins: 3,
    label: '{buyer} from {city} purchased',
  },
  pdp: {
    show_reassurance: true,
    show_back_in_stock: true,
    show_reviews: true,
    show_wear_it_with: true,
    show_wishlist: true,
    show_colors: true,
    show_qty: true,
    show_size_guide: true,
    select_size_label: 'Select a size',
    add_to_bag_label: 'Add to bag',
    size_guide_label: 'Size guide',
    colour_label: 'Colour',
    size_label: 'Size',
    qty_label: 'Quantity',
    fit_prefix: 'Fit:',
    model_prefix: 'Model:',
    wishlist_add_label: 'Add to wishlist',
    wishlist_saved_label: 'Saved in wishlist',
    low_stock_note: 'Only a few left, order soon.',
    out_of_stock_note: 'Out of stock',
    size_guide_modal_title: 'Size guide',
    size_guide_modal_sub: 'Garment measurements in inches. If between sizes, choose the larger size for a relaxed handloom drape.',
    details_heading: 'Details',
    fabric_heading: 'Fabric & care',
    shipping_heading: 'Shipping & returns',
    shipping_body_top: 'Dispatched within {dispatch} business days across Pakistan. Complimentary shipping over PKR {threshold}.',
    shipping_body_bottom: 'Prepaid online only (no Cash on Delivery) — your money is our amanah. Returns accepted within 7 days of delivery.',
    reassurance_bullets: [
      'Prepaid online only (no COD) — your money is our amanah',
      'Complimentary shipping on orders above PKR {threshold}',
      'Returns accepted within 7 days of delivery',
      'Final-sale items are marked on the product page',
    ],
    wear_with_kicker: 'Styled with',
    wear_with_heading: 'Wear it with',
    reviews_kicker: 'Verified craft & fit',
    reviews_heading: 'Customer reviews',
    write_review_label: 'Write a review',
    notify_kicker: 'Notify me when restocked',
    notify_sub: 'Select your sold-out size and we’ll email you the moment it’s back.',
    notify_button_label: 'Notify me when restocked',
  },
  shop_copy: {
    shop_kicker: 'The collection',
    shop_heading: 'Shop',
    shop_intro: 'Handloom and natural fibres, small runs, made close to home.',
    shop_empty: 'No pieces match those filters yet.',
    new_arrivals_kicker: 'Just arrived',
    new_arrivals_heading: 'New Arrivals',
    new_arrivals_sub: 'Fresh from the workshops — small batches, each one counted.',
    gifts_kicker: 'Curated Gifting',
    gifts_heading: 'Gift Selection',
    gifts_intro: 'Considered handloom clothing and wardrobe staples — wrapped in natural linen with a handwritten note on request.',
    filter_button_label: 'Filter',
    sort_label: 'Sort',
    sort_featured: 'Featured',
    sort_price_asc: 'Price: low to high',
    sort_price_desc: 'Price: high to low',
    sort_name: 'Name',
    facet_category_label: 'Category',
    facet_color_label: 'Colour',
    facet_size_label: 'Size',
    facet_fit_label: 'Fit',
    facet_availability_label: 'Availability',
    in_stock_label: 'In stock only',
    clear_all_label: 'Clear all',
    done_label: 'Done',
    clear_filters_label: 'Clear filters',
    gender_all_label: 'All',
    gender_women_label: 'Women',
    gender_men_label: 'Men',
    plp_default_sub: 'Natural fibres, small runs, made close to home.',
    plp_new_in_sub: 'The latest pieces off the loom and out of the dye vats.',
    plp_empty_drop_title: 'The next drop is on the loom',
    plp_empty_drop_sub: 'This category is being woven. Meanwhile, see what just landed.',
    plp_empty_drop_cta: 'New in',
    journal_kicker: 'Stories',
    journal_heading: 'Journal',
    journal_sub: 'Notes on craft, care, and the life of objects at home.',
    journal_read_label: 'Read',
  },
  commerce_copy: {
    drawer_title: 'Item added to your cart',
    drawer_view_cart_label: 'View cart',
    drawer_checkout_label: 'Check out',
    drawer_continue_label: 'Continue shopping',
    drawer_upsell_heading: 'Complete the look',
    cart_kicker: 'Your bag',
    cart_heading: 'Bag',
    cart_checkout_label: 'Checkout',
    cart_save_label: 'Save bag / remind me later (Email or WhatsApp)',
    cart_empty_text: 'Your bag is empty.',
    cart_empty_cta: 'Explore the collection',
    cart_summary_heading: 'Order summary',
    cart_subtotal_label: 'Subtotal',
    cart_shipping_label: 'Shipping',
    cart_shipping_note: 'Calculated at checkout',
    cart_total_label: 'Estimated total',
    cart_remove_label: 'Remove',
    cart_saved_hint: 'Saved. Copy your bag link below:',
    checkout_kicker: 'Checkout',
    checkout_heading: 'Checkout',
    checkout_lede: 'Guest checkout: no account needed. We confirm prices and stock on the server before you pay.',
    checkout_details_heading: 'Your details',
    checkout_address_heading: 'Shipping address',
    checkout_payment_heading: 'Payment',
    checkout_payment_note: 'Pay online via Safepay',
    checkout_summary_heading: 'Order summary',
    checkout_coupon_label: 'Coupon',
    checkout_coupon_apply: 'Apply',
    checkout_submit_label: 'Place order & pay',
    checkout_trust_note: 'Prepaid online only (no COD) — your money is our amanah.',
    lookup_heading: 'Order lookup',
    lookup_sub: 'Enter your order ID and phone number to check your order status and pay any amount still due.',
    lookup_button_label: 'Look up order',
    lookup_progress_heading: 'Order Progress',
    lookup_tracking_heading: 'Shipment Tracking',
    lookup_pay_now_label: 'Pay now',
    success_heading: 'Order received',
    success_body: 'Thank you. Your order has been placed and is awaiting payment confirmation.',
    success_note: 'The payment confirmation arrives via our payment gateway. You will receive an email once the payment is verified.',
    success_track_label: 'Track your order',
    success_shop_label: 'Back to shop',
    wishlist_heading: 'Wishlist',
    wishlist_empty_text: 'Your wishlist is empty. Add items from product pages.',
    not_found_heading: '404',
    not_found_body: 'We couldn’t find that page.',
    not_found_cta: 'Back to shop',
  },
  chrome_copy: {
    nav_women_label: 'Women',
    nav_men_label: 'Men',
    mega_women_heading: 'Shop Women',
    mega_men_heading: 'Shop Men',
    mega_explore_heading: 'Explore',
    explore_links: [
      { label: 'Women', href: '/women' },
      { label: 'Men', href: '/men' },
      { label: 'The Journal', href: '/journal' },
      { label: 'Our Story', href: '/about' },
    ],
    drawer_extra_links: [
      { label: 'The Journal', href: '/journal' },
      { label: 'Our Story', href: '/about' },
      { label: 'Order Lookup', href: '/order-lookup' },
      { label: 'Wishlist', href: '/wishlist' },
      { label: 'Contact', href: '/contact' },
    ],
    search_kicker: 'Search',
    search_placeholder: 'Search for shirts, dresses, knitwear…',
    search_empty_text: 'No matches — try “linen”, “kurta” or “knitwear”.',
    newsletter_placeholder: 'Email address',
    newsletter_button_label: 'Join',
    newsletter_success: 'Thank you — you are on the list.',
    quick_add_label: 'Quick add',
    quick_added_label: 'Added',
  },
  theme: {
    paper_color: '#ffffff',
    surface_color: '#ebebeb',
    ink_color: '#111111',
    muted_color: '#666666',
    accent_color: '#111111',
    line_color: '#e5e5e5',
    footer_bg: '#111111',
    announce_bg: '#111111',
    announce_fg: '#ffffff',
    button_radius_px: 0,
    container_width_px: 1440,
    display_font: 'inter-tight',
    body_font: 'inter',
    header_transparent_hero: true,
  },
  pages: {
    home: DEFAULT_HOME_BLOCKS,
    women: DEFAULT_WOMEN_BLOCKS,
    men: DEFAULT_MEN_BLOCKS,
  },
  custom_pages: [],
  size_guides: DEFAULT_SIZE_GUIDES,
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

export function normalizeBlock(raw, idx = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const type = STOREFRONT_BLOCK_TYPES.includes(raw.type) ? raw.type : null;
  if (!type) return null;
  const def = createDefaultBlock(type, cleanStr(raw.id, `${type}_${idx + 1}`, 48) || `${type}_${idx + 1}`);
  def.enabled = raw.enabled !== false;
  def.start_at = cleanDateTime(raw.start_at);
  def.end_at = cleanDateTime(raw.end_at);

  if (type === 'hero') {
    def.img = safeUrlOrData(raw.img, def.img);
    def.mobile_img = safeUrlOrData(raw.mobile_img, '');
    def.alt = cleanStr(raw.alt, def.alt, 180);
    def.kicker = cleanStr(raw.kicker, def.kicker, 100);
    def.title = cleanStr(raw.title, def.title, 120);
    def.lede = cleanStr(raw.lede, def.lede, 240);
    def.cta1_label = cleanStr(raw.cta1_label, def.cta1_label, 48);
    def.cta1_href = safeHref(raw.cta1_href, def.cta1_href);
    def.cta2_label = cleanStr(raw.cta2_label, def.cta2_label, 48);
    def.cta2_href = safeHref(raw.cta2_href, def.cta2_href);
    const ap = Number(raw.autoplay_ms);
    def.autoplay_ms = Number.isFinite(ap) ? Math.min(15000, Math.max(2500, Math.round(ap))) : 5500;
    def.transition = ['fade', 'slide', 'zoom', 'instant'].includes(raw.transition) ? raw.transition : 'fade';
    const trMs = Number(raw.transition_ms);
    def.transition_ms = def.transition === 'instant'
      ? 0
      : (Number.isFinite(trMs) ? Math.min(2500, Math.max(150, Math.round(trMs))) : 850);
    const rawSlides = Array.isArray(raw.slides) ? raw.slides : [];
    def.slides = rawSlides
      .slice(0, 8)
      .map((s, si) => {
        if (!s || typeof s !== 'object') return null;
        return {
          id: cleanStr(s.id, `slide_${si + 1}`, 40) || `slide_${si + 1}`,
          img: safeUrlOrData(s.img, def.img),
          mobile_img: safeUrlOrData(s.mobile_img, ''),
          alt: cleanStr(s.alt, def.alt, 180),
          kicker: cleanStr(s.kicker, def.kicker, 100),
          title: cleanStr(s.title, def.title, 120),
          lede: cleanStr(s.lede, def.lede, 240),
          cta1_label: cleanStr(s.cta1_label, '', 48),
          cta1_href: safeHref(s.cta1_href, ''),
          cta2_label: cleanStr(s.cta2_label, '', 48),
          cta2_href: safeHref(s.cta2_href, ''),
        };
      })
      .filter(Boolean);
    def.mode = raw.mode === 'slider' || (raw.mode !== 'single' && def.slides.length > 1) ? 'slider' : 'single';
    if (def.mode === 'slider' && def.slides.length > 0) {
      const s0 = def.slides[0];
      def.img = s0.img || def.img;
      def.mobile_img = s0.mobile_img || def.mobile_img;
      def.alt = s0.alt || def.alt;
      def.kicker = s0.kicker;
      def.title = s0.title;
      def.lede = s0.lede;
      def.cta1_label = s0.cta1_label;
      def.cta1_href = s0.cta1_href;
      def.cta2_label = s0.cta2_label;
      def.cta2_href = s0.cta2_href;
    }
  } else if (type === 'video_hero') {
    def.video_url = safeVideoUrl(raw.video_url, '');
    def.poster_img = safeUrlOrData(raw.poster_img || raw.poster, def.poster_img);
    def.mobile_img = safeUrlOrData(raw.mobile_img, '');
    def.kicker = cleanStr(raw.kicker, def.kicker, 100);
    def.title = cleanStr(raw.title, def.title, 120);
    def.lede = cleanStr(raw.lede, def.lede, 240);
    def.cta1_label = cleanStr(raw.cta1_label, def.cta1_label, 48);
    def.cta1_href = safeHref(raw.cta1_href, def.cta1_href);
    def.cta2_label = cleanStr(raw.cta2_label, def.cta2_label, 48);
    def.cta2_href = safeHref(raw.cta2_href, def.cta2_href);
  } else if (type === 'category_strip') {
    def.gender = cleanGender(raw.gender, def.gender);
    def.include_new_in = raw.include_new_in !== false;
  } else if (type === 'collections') {
    def.items = normalizeCollectionItems(raw.items, def.items);
  } else if (type === 'product_rail') {
    def.kicker = cleanStr(raw.kicker, def.kicker, 80);
    def.title = cleanStr(raw.title, def.title, 80);
    def.link_label = cleanStr(raw.link_label, def.link_label, 40);
    def.link_href = safeHref(raw.link_href, def.link_href);
    def.source = cleanSource(raw.source, def.source);
    def.product_ids = cleanProductIds(raw.product_ids);
    def.gender = cleanGender(raw.gender, def.gender);
    def.sort = cleanSort(raw.sort, def.sort);
    def.limit = cleanLimit(raw.limit, def.limit);
  } else if (type === 'campaign_drop') {
    def.img = safeUrlOrData(raw.img, def.img);
    def.mobile_img = safeUrlOrData(raw.mobile_img, '');
    def.alt = cleanStr(raw.alt, def.alt, 180);
    def.kicker = cleanStr(raw.kicker, def.kicker, 80);
    def.title = cleanStr(raw.title, def.title, 100);
    def.cta1_label = cleanStr(raw.cta1_label, def.cta1_label, 48);
    def.cta1_href = safeHref(raw.cta1_href, def.cta1_href);
    def.cta2_label = cleanStr(raw.cta2_label, def.cta2_label, 48);
    def.cta2_href = safeHref(raw.cta2_href, def.cta2_href);
    def.rail_kicker = cleanStr(raw.rail_kicker, def.rail_kicker, 60);
    def.rail_title = cleanStr(raw.rail_title, def.rail_title, 80);
    def.rail_link_label = cleanStr(raw.rail_link_label, def.rail_link_label, 40);
    def.rail_link_href = safeHref(raw.rail_link_href, def.rail_link_href);
    def.source = cleanSource(raw.source, def.source);
    def.product_ids = cleanProductIds(raw.product_ids);
    def.gender = cleanGender(raw.gender, def.gender);
    def.sort = cleanSort(raw.sort, def.sort);
    def.limit = cleanLimit(raw.limit, def.limit);
  } else if (type === 'focus') {
    def.title = cleanStr(raw.title, def.title, 80);
    def.mode = raw.mode === 'custom' ? 'custom' : 'auto';
    if (Array.isArray(raw.tabs)) {
      const tabs = raw.tabs
        .slice(0, 8)
        .map((t, ti) => {
          if (!t || typeof t !== 'object') return null;
          const label = cleanStr(t.label, '', 50);
          if (!label) return null;
          return {
            id: cleanStr(t.id, `tab_${ti + 1}`, 32) || `tab_${ti + 1}`,
            label,
            source: cleanSource(t.source, 'all'),
            product_ids: cleanProductIds(t.product_ids),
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
    def.countdown_end = cleanDateTime(raw.countdown_end);
  } else if (type === 'marquee') {
    if (Array.isArray(raw.items)) {
      const items = raw.items.map((x) => cleanStr(x, '', 60)).filter(Boolean).slice(0, 12);
      if (items.length) def.items = items;
    }
    def.tone = ['ink', 'sand', 'paper'].includes(raw.tone) ? raw.tone : 'ink';
  } else if (type === 'split_lookbook') {
    def.img = safeUrlOrData(raw.img, def.img);
    def.alt = cleanStr(raw.alt, def.alt, 160);
    def.kicker = cleanStr(raw.kicker, def.kicker, 60);
    def.title = cleanStr(raw.title, def.title, 100);
    def.text = cleanStr(raw.text || raw.lede, def.text, 240);
    def.cta_label = cleanStr(raw.cta_label, def.cta_label, 48);
    def.cta_href = safeHref(raw.cta_href, def.cta_href);
    def.source = cleanSource(raw.source, def.source);
    def.product_ids = cleanProductIds(raw.product_ids);
    def.gender = cleanGender(raw.gender, def.gender);
    def.sort = cleanSort(raw.sort, def.sort);
    def.limit = Math.min(8, Math.max(2, Number(raw.limit) || 4));
    def.align = (raw.align || raw.layout) === 'right' ? 'right' : 'left';
  } else if (type === 'editorial_grid') {
    def.heading = cleanStr(raw.heading || raw.title, def.heading, 80);
    def.columns = Number(raw.columns) === 2 ? 2 : 3;
    const rawCards = Array.isArray(raw.cards) ? raw.cards : (Array.isArray(raw.items) ? raw.items : null);
    if (rawCards) {
      const cards = rawCards
        .slice(0, 6)
        .map((c, ci) => {
          if (!c || typeof c !== 'object') return null;
          const title = cleanStr(c.title, '', 80);
          if (!title) return null;
          return {
            id: cleanStr(c.id, `eg${ci + 1}`, 32) || `eg${ci + 1}`,
            img: safeUrlOrData(c.img, '/images/garments/w-dress-clay.jpg'),
            kicker: cleanStr(c.kicker, '', 40),
            title,
            href: safeHref(c.href, '/shop'),
          };
        })
        .filter(Boolean);
      if (cards.length) def.cards = cards;
    }
  } else if (type === 'faq_notice') {
    def.kicker = cleanStr(raw.kicker, def.kicker, 60);
    def.title = cleanStr(raw.title, def.title, 100);
    if (Array.isArray(raw.items)) {
      const items = raw.items
        .slice(0, 10)
        .map((it) => {
          if (!it || typeof it !== 'object') return null;
          const q = cleanStr(it.q, '', 140);
          const a = cleanStr(it.a, '', 400);
          return q && a ? { q, a } : null;
        })
        .filter(Boolean);
      if (items.length) def.items = items;
    }
  } else if (type === 'category_rail') {
    def.mode = raw.mode === 'auto' ? 'auto' : 'custom';
    def.gender = cleanGender(raw.gender, def.gender);
    def.include_new_in = raw.include_new_in === true;
    def.kicker = cleanStr(raw.kicker, '', 60);
    def.heading = cleanStr(raw.heading, '', 80);
    const cols = Number(raw.columns);
    def.columns = [4, 5, 6].includes(cols) ? cols : 6;
    def.label_style = ['center-overlay', 'bottom-overlay', 'below-clean'].includes(raw.label_style) ? raw.label_style : 'center-overlay';
    if (Array.isArray(raw.cards)) {
      const cards = raw.cards.slice(0, 12).map((c, ci) => {
        if (!c || typeof c !== 'object') return null;
        const label = cleanStr(c.label, '', 50);
        if (!label) return null;
        return {
          id: cleanStr(c.id, `cr${ci + 1}`, 32) || `cr${ci + 1}`,
          label,
          href: safeHref(c.href, '/shop'),
          img: safeUrlOrData(c.img, '/images/garments/m-shirt-slate.jpg'),
        };
      }).filter(Boolean);
      if (cards.length) def.cards = cards;
    }
  } else if (type === 'bento_mosaic') {
    def.kicker = cleanStr(raw.kicker, def.kicker, 60);
    def.heading = cleanStr(raw.heading, def.heading, 100);
    if (Array.isArray(raw.tiles)) {
      const tiles = raw.tiles.slice(0, 6).map((t, ti) => {
        if (!t || typeof t !== 'object') return null;
        const title = cleanStr(t.title, '', 80);
        if (!title) return null;
        return {
          id: cleanStr(t.id, `bm${ti + 1}`, 32) || `bm${ti + 1}`,
          kicker: cleanStr(t.kicker, '', 40),
          title,
          tag: cleanStr(t.tag, '', 28),
          href: safeHref(t.href, '/shop'),
          img: safeUrlOrData(t.img, '/images/garments/w-dress-clay.jpg'),
        };
      }).filter(Boolean);
      if (tiles.length) def.tiles = tiles;
    }
  } else if (type === 'atelier_manifesto') {
    def.eyebrow = cleanStr(raw.eyebrow, def.eyebrow, 60);
    def.headline = cleanStr(raw.headline, def.headline, 180);
    def.emphasis = cleanStr(raw.emphasis, def.emphasis, 60);
    def.body = cleanStr(raw.body, def.body, 320);
    def.cta_label = cleanStr(raw.cta_label, def.cta_label, 48);
    def.cta_href = safeHref(raw.cta_href, def.cta_href);
    def.tone = ['paper', 'sand', 'ink'].includes(raw.tone) ? raw.tone : 'paper';
    if (Array.isArray(raw.pillars)) {
      const pillars = raw.pillars.slice(0, 4).map((p, pi) => {
        if (!p || typeof p !== 'object') return null;
        const title = cleanStr(p.title, '', 60);
        const detail = cleanStr(p.detail, '', 180);
        return title ? { num: cleanStr(p.num, `0${pi + 1}`, 8), title, detail } : null;
      }).filter(Boolean);
      if (pillars.length) def.pillars = pillars;
    }
  } else if (type === 'lookbook_hotspot') {
    def.kicker = cleanStr(raw.kicker, def.kicker, 60);
    def.title = cleanStr(raw.title, def.title, 100);
    def.subtitle = cleanStr(raw.subtitle, def.subtitle, 180);
    def.img = safeUrlOrData(raw.img, def.img);
    if (Array.isArray(raw.spots)) {
      const spots = raw.spots.slice(0, 8).map((s, si) => {
        if (!s || typeof s !== 'object') return null;
        const label = cleanStr(s.label, '', 60);
        if (!label) return null;
        return {
          id: cleanStr(s.id, `sp${si + 1}`, 32) || `sp${si + 1}`,
          x: Math.min(94, Math.max(6, Number(s.x) || 50)),
          y: Math.min(94, Math.max(6, Number(s.y) || 50)),
          label,
          price: cleanStr(s.price, '', 32),
          href: safeHref(s.href, '/shop'),
          img: safeUrlOrData(s.img, '/images/garments/w-dress-clay.jpg'),
        };
      }).filter(Boolean);
      if (spots.length) def.spots = spots;
    }
  } else if (type === 'sticky_story') {
    def.kicker = cleanStr(raw.kicker, def.kicker, 60);
    def.title = cleanStr(raw.title, def.title, 100);
    def.body = cleanStr(raw.body, def.body, 320);
    def.cta_label = cleanStr(raw.cta_label, def.cta_label, 48);
    def.cta_href = safeHref(raw.cta_href, def.cta_href);
    if (Array.isArray(raw.frames)) {
      const frames = raw.frames.slice(0, 6).map((f, fi) => {
        if (!f || typeof f !== 'object') return null;
        return {
          id: cleanStr(f.id, `sf${fi + 1}`, 32) || `sf${fi + 1}`,
          img: safeUrlOrData(f.img, '/images/look/hero-women.jpg'),
          caption: cleanStr(f.caption, '', 80),
        };
      }).filter(Boolean);
      if (frames.length) def.frames = frames;
    }
  } else if (type === 'compare_slider') {
    def.kicker = cleanStr(raw.kicker, def.kicker, 60);
    def.title = cleanStr(raw.title, def.title, 100);
    def.subtitle = cleanStr(raw.subtitle, def.subtitle, 180);
    def.left_label = cleanStr(raw.left_label, def.left_label, 48);
    def.left_img = safeUrlOrData(raw.left_img, def.left_img);
    def.right_label = cleanStr(raw.right_label, def.right_label, 48);
    def.right_img = safeUrlOrData(raw.right_img, def.right_img);
    const pct = Number(raw.initial_pct);
    def.initial_pct = Number.isFinite(pct) ? Math.min(85, Math.max(15, Math.round(pct))) : 50;
  } else if (type === 'product_spotlight') {
    def.kicker = cleanStr(raw.kicker, def.kicker, 60);
    def.title = cleanStr(raw.title, def.title, 100);
    def.subtitle = cleanStr(raw.subtitle, def.subtitle, 240);
    def.price_text = cleanStr(raw.price_text, def.price_text, 40);
    def.badge = cleanStr(raw.badge, def.badge, 30);
    def.img_main = safeUrlOrData(raw.img_main, def.img_main);
    def.img_detail = safeUrlOrData(raw.img_detail, def.img_detail);
    def.cta_label = cleanStr(raw.cta_label, def.cta_label, 48);
    def.cta_href = safeHref(raw.cta_href, def.cta_href);
    if (Array.isArray(raw.specs)) {
      const specs = raw.specs.map((s) => cleanStr(s, '', 60)).filter(Boolean).slice(0, 6);
      if (specs.length) def.specs = specs;
    }
  } else if (type === 'collage_triptych') {
    def.kicker = cleanStr(raw.kicker, def.kicker, 60);
    def.heading = cleanStr(raw.heading, def.heading, 100);
    if (Array.isArray(raw.frames)) {
      const frames = raw.frames.slice(0, 3).map((f, fi) => {
        if (!f || typeof f !== 'object') return null;
        return {
          id: cleanStr(f.id, `ct${fi + 1}`, 32) || `ct${fi + 1}`,
          caption: cleanStr(f.caption, '', 48),
          title: cleanStr(f.title, '', 60),
          href: safeHref(f.href, '/shop'),
          img: safeUrlOrData(f.img, '/images/garments/w-dress-clay.jpg'),
        };
      }).filter(Boolean);
      if (frames.length) def.frames = frames;
    }
  } else if (type === 'stats_press') {
    def.kicker = cleanStr(raw.kicker, def.kicker, 60);
    def.heading = cleanStr(raw.heading, def.heading, 100);
    def.tone = ['sand', 'paper', 'ink'].includes(raw.tone) ? raw.tone : 'sand';
    if (Array.isArray(raw.items)) {
      const items = raw.items.slice(0, 4).map((it) => {
        if (!it || typeof it !== 'object') return null;
        const stat = cleanStr(it.stat, '', 48);
        const label = cleanStr(it.label, '', 60);
        return stat || label ? { stat, label, note: cleanStr(it.note, '', 100) } : null;
      }).filter(Boolean);
      if (items.length) def.items = items;
    }
  } else if (type === 'video_reel_grid') {
    def.kicker = cleanStr(raw.kicker, def.kicker, 60);
    def.heading = cleanStr(raw.heading, def.heading, 100);
    if (Array.isArray(raw.reels)) {
      const reels = raw.reels.slice(0, 4).map((r, ri) => {
        if (!r || typeof r !== 'object') return null;
        return {
          id: cleanStr(r.id, `vr${ri + 1}`, 32) || `vr${ri + 1}`,
          title: cleanStr(r.title, 'Reel', 60),
          tag: cleanStr(r.tag, '', 30),
          href: safeHref(r.href, '/shop'),
          poster: safeUrlOrData(r.poster, '/images/look/hero-women.jpg'),
          video_url: safeVideoUrl(r.video_url, ''),
        };
      }).filter(Boolean);
      if (reels.length) def.reels = reels;
    }
  } else if (type === 'newsletter_banner') {
    def.kicker = cleanStr(raw.kicker, def.kicker, 60);
    def.title = cleanStr(raw.title, def.title, 120);
    def.subtitle = cleanStr(raw.subtitle, def.subtitle, 220);
    def.cta_label = cleanStr(raw.cta_label, def.cta_label, 48);
    def.img = safeUrlOrData(raw.img, def.img);
    def.tone = ['ink', 'sand'].includes(raw.tone) ? raw.tone : 'ink';
  } else if (type === 'dual_banner') {
    def.left_kicker = cleanStr(raw.left_kicker, def.left_kicker, 48);
    def.left_title = cleanStr(raw.left_title, def.left_title, 80);
    def.left_cta = cleanStr(raw.left_cta, def.left_cta, 48);
    def.left_href = safeHref(raw.left_href, def.left_href);
    def.left_img = safeUrlOrData(raw.left_img, def.left_img);
    def.right_kicker = cleanStr(raw.right_kicker, def.right_kicker, 48);
    def.right_title = cleanStr(raw.right_title, def.right_title, 80);
    def.right_cta = cleanStr(raw.right_cta, def.right_cta, 48);
    def.right_href = safeHref(raw.right_href, def.right_href);
    def.right_img = safeUrlOrData(raw.right_img, def.right_img);
  } else if (type === 'tabbed_showcase') {
    def.kicker = cleanStr(raw.kicker, def.kicker, 60);
    def.heading = cleanStr(raw.heading, def.heading, 100);
    if (Array.isArray(raw.tabs)) {
      const tabs = raw.tabs.slice(0, 4).map((t, ti) => {
        if (!t || typeof t !== 'object') return null;
        const cards = (Array.isArray(t.cards) ? t.cards : []).slice(0, 8).map((c) => {
          if (!c || typeof c !== 'object') return null;
          return {
            title: cleanStr(c.title, 'Piece', 80),
            price: cleanStr(c.price, '', 40),
            href: safeHref(c.href, '/shop'),
            img: safeUrlOrData(c.img, '/images/garments/w-dress-clay.jpg'),
          };
        }).filter(Boolean);
        return {
          id: cleanStr(t.id, `ts${ti + 1}`, 32) || `ts${ti + 1}`,
          label: cleanStr(t.label, `Tab ${ti + 1}`, 40),
          cta_label: cleanStr(t.cta_label, 'View All', 40),
          cta_href: safeHref(t.cta_href, '/shop'),
          cards,
        };
      }).filter(Boolean);
      if (tabs.length) def.tabs = tabs;
    }
  } else if (type === 'editorial_spread') {
    def.spread_num = cleanStr(raw.spread_num, def.spread_num, 40);
    def.align = raw.align === 'right' ? 'right' : 'left';
    def.kicker = cleanStr(raw.kicker, def.kicker, 60);
    def.title = cleanStr(raw.title, def.title, 120);
    def.notes = cleanStr(raw.notes, def.notes, 500);
    def.img = safeUrlOrData(raw.img, def.img);
    if (Array.isArray(raw.pieces)) {
      const pieces = raw.pieces.slice(0, 6).map((p) => {
        if (!p || typeof p !== 'object') return null;
        return {
          label: cleanStr(p.label, 'Piece', 80),
          detail: cleanStr(p.detail, '', 80),
          price: cleanStr(p.price, '', 40),
          href: safeHref(p.href, '/shop'),
        };
      }).filter(Boolean);
      if (pieces.length) def.pieces = pieces;
    }
  } else if (type === 'bundle_builder') {
    def.kicker = cleanStr(raw.kicker, def.kicker, 60);
    def.heading = cleanStr(raw.heading, def.heading, 100);
    def.subtitle = cleanStr(raw.subtitle, def.subtitle, 220);
    def.savings_badge = cleanStr(raw.savings_badge, def.savings_badge, 48);
    def.hero_img = safeUrlOrData(raw.hero_img, def.hero_img);
    def.cta_label = cleanStr(raw.cta_label, def.cta_label, 48);
    def.cta_href = safeHref(raw.cta_href, def.cta_href);
    if (Array.isArray(raw.pieces)) {
      const pieces = raw.pieces.slice(0, 6).map((p) => {
        if (!p || typeof p !== 'object') return null;
        return {
          label: cleanStr(p.label, 'Piece', 80),
          meta: cleanStr(p.meta, '', 80),
          price: cleanStr(p.price, '', 40),
          href: safeHref(p.href, '/shop'),
          img: safeUrlOrData(p.img, '/images/garments/m-shirt-slate.jpg'),
        };
      }).filter(Boolean);
      if (pieces.length) def.pieces = pieces;
    }
  } else if (type === 'asymmetric_masonry') {
    def.kicker = cleanStr(raw.kicker, def.kicker, 60);
    def.heading = cleanStr(raw.heading, def.heading, 100);
    if (Array.isArray(raw.tiles)) {
      const tiles = raw.tiles.slice(0, 12).map((t, ti) => {
        if (!t || typeof t !== 'object') return null;
        return {
          id: cleanStr(t.id, `am${ti + 1}`, 32) || `am${ti + 1}`,
          kicker: cleanStr(t.kicker, '', 40),
          title: cleanStr(t.title, 'Look', 80),
          tag: cleanStr(t.tag, '', 36),
          href: safeHref(t.href, '/shop'),
          img: safeUrlOrData(t.img, '/images/garments/w-dress-clay.jpg'),
          ratio: ['tall', 'wide', 'square'].includes(t.ratio) ? t.ratio : 'tall',
        };
      }).filter(Boolean);
      if (tiles.length) def.tiles = tiles;
    }
  } else if (type === 'trust_guarantees') {
    def.kicker = cleanStr(raw.kicker, def.kicker, 60);
    def.heading = cleanStr(raw.heading, def.heading, 100);
    def.tone = ['paper', 'sand', 'ink'].includes(raw.tone) ? raw.tone : 'paper';
    if (Array.isArray(raw.items)) {
      const items = raw.items.slice(0, 6).map((it) => {
        if (!it || typeof it !== 'object') return null;
        return {
          icon: ['truck', 'refresh', 'leaf', 'shield', 'sparkle'].includes(it.icon) ? it.icon : 'shield',
          title: cleanStr(it.title, 'Guarantee', 60),
          detail: cleanStr(it.detail, '', 160),
          href: safeHref(it.href, '/shipping'),
        };
      }).filter(Boolean);
      if (items.length) def.items = items;
    }
  } else if (type === 'scroll_chapters') {
    def.kicker = cleanStr(raw.kicker, def.kicker, 60);
    def.heading = cleanStr(raw.heading, def.heading, 100);
    if (Array.isArray(raw.chapters)) {
      const chapters = raw.chapters.slice(0, 6).map((c, ci) => {
        if (!c || typeof c !== 'object') return null;
        return {
          num: cleanStr(c.num, `0${ci + 1}`, 12),
          title: cleanStr(c.title, `Chapter ${ci + 1}`, 80),
          subtitle: cleanStr(c.subtitle, '', 100),
          body: cleanStr(c.body, '', 420),
          cta_label: cleanStr(c.cta_label, 'Explore', 48),
          cta_href: safeHref(c.cta_href, '/shop'),
          img: safeUrlOrData(c.img, '/images/look/banner-runway.jpg'),
        };
      }).filter(Boolean);
      if (chapters.length) def.chapters = chapters;
    }
  }
  return def;
}

function migrateLegacyHomeBlocks(raw) {
  const map = {
    hero: normalizeBlock({ ...(raw.hero || {}), id: 'home_hero', type: 'hero' }),
    collections: normalizeBlock({ items: raw.collections, id: 'home_collections', type: 'collections' }),
    featured_rail: normalizeBlock({ ...(raw.featured_rail || {}), id: 'home_featured_rail', type: 'product_rail' }),
    campaign_drop: normalizeBlock({ ...(raw.campaign_drop || {}), id: 'home_campaign_drop', type: 'campaign_drop' }),
    focus: normalizeBlock({ ...(raw.focus || {}), id: 'home_focus', type: 'focus' }),
  };
  const seen = new Set();
  const order = [];
  if (Array.isArray(raw.section_order)) {
    for (const k of raw.section_order) {
      if (STOREFRONT_SECTIONS.includes(k) && !seen.has(k)) {
        seen.add(k);
        order.push(k);
      }
    }
  }
  for (const k of STOREFRONT_SECTIONS) {
    if (!seen.has(k)) order.push(k);
  }
  return order.map((k) => map[k]).filter(Boolean);
}

export function normalizeStorefrontConfig(raw) {
  const base = cloneDefaultStorefrontConfig();
  if (!raw || typeof raw !== 'object') return base;

  if (raw.announcement && typeof raw.announcement === 'object') {
    base.announcement.enabled = raw.announcement.enabled !== false;
    base.announcement.text = cleanStr(raw.announcement.text, base.announcement.text, 180);
    base.announcement.href = safeHref(raw.announcement.href, '');
    base.announcement.start_at = cleanDateTime(raw.announcement.start_at);
    base.announcement.end_at = cleanDateTime(raw.announcement.end_at);
    base.announcement.countdown_end = cleanDateTime(raw.announcement.countdown_end);
  }

  if (raw.mega_feature && typeof raw.mega_feature === 'object') {
    base.mega_feature.img = safeUrlOrData(raw.mega_feature.img, base.mega_feature.img);
    base.mega_feature.kicker = cleanStr(raw.mega_feature.kicker, base.mega_feature.kicker, 60);
    base.mega_feature.title = cleanStr(raw.mega_feature.title, base.mega_feature.title, 80);
    base.mega_feature.href = safeHref(raw.mega_feature.href, base.mega_feature.href);
  }
  if (raw.mega_secondary_feature && typeof raw.mega_secondary_feature === 'object') {
    base.mega_secondary_feature.img = safeUrlOrData(raw.mega_secondary_feature.img, base.mega_secondary_feature.img);
    base.mega_secondary_feature.kicker = cleanStr(raw.mega_secondary_feature.kicker, base.mega_secondary_feature.kicker, 60);
    base.mega_secondary_feature.title = cleanStr(raw.mega_secondary_feature.title, base.mega_secondary_feature.title, 80);
    base.mega_secondary_feature.href = safeHref(raw.mega_secondary_feature.href, base.mega_secondary_feature.href);
  }
  if (['atelier-center', 'editorial-left', 'split-search', 'double-deck', 'floating-glass'].includes(raw.header_preset)) {
    base.header_preset = raw.header_preset;
  }
  if (['editorial-split', 'visual-lookbook', 'category-pills', 'sidebar-directory', 'full-bleed-showcase'].includes(raw.mega_preset)) {
    base.mega_preset = raw.mega_preset;
  }
  if (['monolith-mark', 'tonal-minimal', 'atelier-split', 'centered-maison', 'architectural-grid'].includes(raw.footer_preset)) {
    base.footer_preset = raw.footer_preset;
  }

  if (raw.header_brand !== undefined) {
    base.header_brand = cleanStr(raw.header_brand, base.header_brand, 40) || base.header_brand;
  }
  if (raw.header_top_link && typeof raw.header_top_link === 'object') {
    base.header_top_link = {
      label: cleanStr(raw.header_top_link.label, base.header_top_link.label, 32),
      href: safeHref(raw.header_top_link.href, base.header_top_link.href),
    };
  }

  if (raw.header_nav && typeof raw.header_nav === 'object') {
    ['women', 'men'].forEach((g) => {
      if (Array.isArray(raw.header_nav[g])) {
        const links = raw.header_nav[g]
          .slice(0, 12)
          .map((l) => {
            const label = cleanStr(l?.label, '', 48);
            const href = safeHref(l?.href, '');
            return label && href ? { label, href } : null;
          })
          .filter(Boolean);
        if (links.length) base.header_nav[g] = links;
      }
    });
  }

  if (Array.isArray(raw.facts)) {
    const facts = raw.facts
      .slice(0, 4)
      .map((f) => {
        const title = cleanStr(f?.title, '', 60);
        const detail = cleanStr(f?.detail, '', 100);
        return title && detail ? { title, detail } : null;
      })
      .filter(Boolean);
    if (facts.length) base.facts = facts;
  }

  if (raw.footer && typeof raw.footer === 'object') {
    if (Array.isArray(raw.footer.columns)) {
      const cols = raw.footer.columns
        .slice(0, 4)
        .map((c) => {
          const title = cleanStr(c?.title, '', 50);
          const links = Array.isArray(c?.links)
            ? c.links
                .slice(0, 10)
                .map((l) => {
                  const label = cleanStr(l?.label, '', 50);
                  const href = safeHref(l?.href, '');
                  return label && href ? { label, href } : null;
                })
                .filter(Boolean)
            : [];
          return title && links.length ? { title, links } : null;
        })
        .filter(Boolean);
      if (cols.length) base.footer.columns = cols;
    }
    if (raw.footer.newsletter_title !== undefined) base.footer.newsletter_title = cleanStr(raw.footer.newsletter_title, base.footer.newsletter_title, 60);
    if (raw.footer.newsletter_copy !== undefined) base.footer.newsletter_copy = cleanStr(raw.footer.newsletter_copy, base.footer.newsletter_copy, 160);
    if (raw.footer.legal !== undefined) base.footer.legal = cleanStr(raw.footer.legal, base.footer.legal, 120);
    if (raw.footer.region_label !== undefined) base.footer.region_label = cleanStr(raw.footer.region_label, base.footer.region_label, 48);
    if (Array.isArray(raw.footer.bottom_links)) {
      const bl = raw.footer.bottom_links
        .slice(0, 6)
        .map((l) => {
          const label = cleanStr(l?.label, '', 40);
          const href = safeHref(l?.href, '');
          return label && href ? { label, href } : null;
        })
        .filter(Boolean);
      if (bl.length) base.footer.bottom_links = bl;
    }
  }

  if (raw.contact && typeof raw.contact === 'object') {
    base.contact.email = cleanStr(raw.contact.email, base.contact.email, 120) || base.contact.email;
    base.contact.hours = cleanStr(raw.contact.hours, base.contact.hours, 100);
    base.contact.location_note = cleanStr(raw.contact.location_note, base.contact.location_note, 160);
    const cleanSocial = (u) => {
      const s = cleanStr(u, '', 200);
      return /^https?:\/\//i.test(s) ? s : '';
    };
    base.contact.instagram_url = cleanSocial(raw.contact.instagram_url);
    base.contact.facebook_url = cleanSocial(raw.contact.facebook_url);
    base.contact.tiktok_url = cleanSocial(raw.contact.tiktok_url);
    base.contact.youtube_url = cleanSocial(raw.contact.youtube_url);
  }

  if (raw.shipping && typeof raw.shipping === 'object') {
    const th = Number(raw.shipping.free_shipping_threshold_pkr);
    base.shipping.free_shipping_threshold_pkr = Number.isFinite(th) && th >= 0 ? Math.min(500000, Math.round(th)) : base.shipping.free_shipping_threshold_pkr;
    const dd = Number(raw.shipping.dispatch_time_days);
    base.shipping.dispatch_time_days = Number.isFinite(dd) && dd >= 1 ? Math.min(30, Math.round(dd)) : base.shipping.dispatch_time_days;
    if (raw.shipping.notes !== undefined) {
      base.shipping.notes = cleanStr(raw.shipping.notes, base.shipping.notes, 240);
    }
    base.shipping.estimator_enabled = raw.shipping.estimator_enabled !== false;
    if (raw.shipping.estimator_title !== undefined) {
      base.shipping.estimator_title = cleanStr(raw.shipping.estimator_title, base.shipping.estimator_title, 60) || base.shipping.estimator_title;
    }
    if (raw.shipping.courier_prefix !== undefined) {
      base.shipping.courier_prefix = cleanStr(raw.shipping.courier_prefix, '', 30);
    }
    if (raw.shipping.free_label !== undefined) {
      base.shipping.free_label = cleanStr(raw.shipping.free_label, base.shipping.free_label, 60) || base.shipping.free_label;
    }
    if (raw.shipping.threshold_template !== undefined) {
      base.shipping.threshold_template = cleanStr(raw.shipping.threshold_template, base.shipping.threshold_template, 80);
    }
    if (raw.shipping.arrival_template !== undefined) {
      base.shipping.arrival_template = cleanStr(raw.shipping.arrival_template, base.shipping.arrival_template, 80) || base.shipping.arrival_template;
    }
    if (raw.shipping.dispatch_template !== undefined) {
      base.shipping.dispatch_template = cleanStr(raw.shipping.dispatch_template, base.shipping.dispatch_template, 80);
    }
    if (Array.isArray(raw.shipping.rates)) {
      const seenCities = new Set();
      const rates = raw.shipping.rates
        .slice(0, 80)
        .map((r) => {
          const city = cleanStr(r?.city, '', 60);
          if (!city || seenCities.has(city.toLowerCase())) return null;
          seenCities.add(city.toLowerCase());
          const fee = Math.max(0, Math.min(50000, Math.round(Number(r?.fee_pkr) || 0)));
          return {
            city,
            fee_pkr: fee,
            estimated_days: cleanStr(r?.estimated_days, '2-3', 24) || '2-3',
            courier: r?.courier !== undefined ? cleanStr(r.courier, '', 40) : 'TCS',
          };
        })
        .filter(Boolean);
      if (rates.length) base.shipping.rates = rates;
    }
  }

  if (raw.seo && typeof raw.seo === 'object') {
    base.seo.default_title = cleanStr(raw.seo.default_title, base.seo.default_title, 100);
    base.seo.default_description = cleanStr(raw.seo.default_description, base.seo.default_description, 200);
    base.seo.og_image = safeUrlOrData(raw.seo.og_image, base.seo.og_image);
    base.seo.og_site_name = cleanStr(raw.seo.og_site_name, base.seo.og_site_name, 60);
    const tw = cleanStr(raw.seo.twitter_handle, '', 40).replace(/[^a-zA-Z0-9_@]/g, '');
    base.seo.twitter_handle = tw ? (tw.startsWith('@') ? tw : `@${tw}`) : '';
    base.seo.google_site_verification = cleanStr(raw.seo.google_site_verification, '', 120).replace(/[^a-zA-Z0-9_-]/g, '');
    base.seo.meta_domain_verification = cleanStr(raw.seo.meta_domain_verification, '', 120).replace(/[^a-zA-Z0-9_-]/g, '');
    const ga4 = cleanStr(raw.seo.ga4_id, '', 32).toUpperCase().replace(/[^A-Z0-9-]/g, '');
    base.seo.ga4_id = /^G-[A-Z0-9]{4,20}$/.test(ga4) ? ga4 : '';
    const mp = cleanStr(raw.seo.meta_pixel_id, '', 32).replace(/[^0-9]/g, '');
    base.seo.meta_pixel_id = /^\d{6,24}$/.test(mp) ? mp : '';
    const tp = cleanStr(raw.seo.tiktok_pixel_id, '', 40).replace(/[^a-zA-Z0-9_-]/g, '');
    base.seo.tiktok_pixel_id = /^[A-Za-z0-9_-]{6,36}$/.test(tp) ? tp : '';
    const idxKey = cleanStr(raw.seo.indexnow_key, '', 64).replace(/[^a-zA-Z0-9-]/g, '');
    base.seo.indexnow_key = idxKey.length >= 8 ? idxKey : '';
  }

  if (raw.pages && typeof raw.pages === 'object') {
    ['home', 'women', 'men'].forEach((pageKey) => {
      if (Array.isArray(raw.pages[pageKey])) {
        base.pages[pageKey] = raw.pages[pageKey].slice(0, 24).map((b, i) => normalizeBlock(b, i)).filter(Boolean);
      }
    });
  } else if (Array.isArray(raw.blocks)) {
    base.pages.home = raw.blocks.slice(0, 24).map((b, i) => normalizeBlock(b, i)).filter(Boolean);
  } else if (raw.hero || raw.collections || raw.featured_rail || raw.campaign_drop || raw.focus || raw.section_order) {
    base.pages.home = migrateLegacyHomeBlocks(raw);
  }

  if (Array.isArray(raw.custom_pages)) {
    const seenSlugs = new Set();
    base.custom_pages = raw.custom_pages
      .slice(0, 20)
      .map((cp, ci) => {
        if (!cp || typeof cp !== 'object') return null;
        const slug = slugifyCampaignSlug(cp.slug || cp.title || `campaign-${ci + 1}`);
        if (!slug || seenSlugs.has(slug)) return null;
        seenSlugs.add(slug);
        return {
          slug,
          title: cleanStr(cp.title, slug, 100) || slug,
          description: cleanStr(cp.description || cp.seo_description, '', 200),
          og_image: safeUrlOrData(cp.og_image, ''),
          enabled: cp.enabled !== false,
          start_at: cleanDateTime(cp.start_at),
          end_at: cleanDateTime(cp.end_at),
          blocks: Array.isArray(cp.blocks) ? cp.blocks.slice(0, 24).map((b, i) => normalizeBlock(b, i)).filter(Boolean) : [createDefaultBlock('hero', `cp_${slug}_hero`)],
        };
      })
      .filter(Boolean);
  }

  if (raw.concierge && typeof raw.concierge === 'object') {
    let waDigits = String(raw.concierge.whatsapp_number || '').replace(/[^\d]/g, '');
    if (waDigits.startsWith('03') && waDigits.length === 11) {
      waDigits = '92' + waDigits.slice(1);
    } else if (waDigits.startsWith('00')) {
      waDigits = waDigits.slice(2);
    }
    base.concierge.whatsapp_enabled = raw.concierge.whatsapp_enabled !== false;
    base.concierge.whatsapp_number = waDigits.length >= 7 && waDigits.length <= 15 ? waDigits : '';
    base.concierge.whatsapp_label = cleanStr(raw.concierge.whatsapp_label, base.concierge.whatsapp_label, 32) || base.concierge.whatsapp_label;
    base.concierge.whatsapp_prefill = cleanStr(raw.concierge.whatsapp_prefill, base.concierge.whatsapp_prefill, 160);
  }

  if (raw.viewer_counter && typeof raw.viewer_counter === 'object') {
    const mode = ['both', 'live', 'simulated'].includes(raw.viewer_counter.mode)
      ? raw.viewer_counter.mode
      : base.viewer_counter.mode;
    const rawMin = Number(raw.viewer_counter.min);
    const rawMax = Number(raw.viewer_counter.max);
    const lo = Number.isFinite(rawMin) ? Math.max(0, Math.min(500, Math.round(rawMin))) : base.viewer_counter.min;
    const hi = Number.isFinite(rawMax) ? Math.max(lo, Math.min(500, Math.round(rawMax))) : Math.max(lo, base.viewer_counter.max);
    const win = Number(raw.viewer_counter.window_sec);
    base.viewer_counter = {
      enabled: raw.viewer_counter.enabled !== false,
      mode,
      min: lo,
      max: hi,
      window_sec: Number.isFinite(win) ? Math.max(30, Math.min(900, Math.round(win))) : base.viewer_counter.window_sec,
      label: cleanStr(raw.viewer_counter.label, base.viewer_counter.label, 100) || base.viewer_counter.label,
    };
  }

  if (raw.sales_toast && typeof raw.sales_toast === 'object') {
    const mode = ['both', 'live', 'simulated'].includes(raw.sales_toast.mode)
      ? raw.sales_toast.mode
      : base.sales_toast.mode;
    const iv = Number(raw.sales_toast.interval_sec);
    const dur = Number(raw.sales_toast.duration_sec);
    const winH = Number(raw.sales_toast.window_hours);
    const rawSimMin = Number(raw.sales_toast.sim_min_mins);
    const rawSimMax = Number(raw.sales_toast.sim_max_mins);
    const simLo = Number.isFinite(rawSimMin) ? Math.max(0, Math.min(1440, Math.round(rawSimMin))) : base.sales_toast.sim_min_mins;
    const simHi = Number.isFinite(rawSimMax) ? Math.max(simLo, Math.min(1440, Math.round(rawSimMax))) : Math.max(simLo, base.sales_toast.sim_max_mins);
    base.sales_toast = {
      enabled: raw.sales_toast.enabled !== false,
      mode,
      interval_sec: Number.isFinite(iv) ? Math.max(8, Math.min(180, Math.round(iv))) : base.sales_toast.interval_sec,
      duration_sec: Number.isFinite(dur) ? Math.max(3, Math.min(20, Math.round(dur))) : base.sales_toast.duration_sec,
      window_hours: Number.isFinite(winH) ? Math.max(1, Math.min(720, Math.round(winH))) : base.sales_toast.window_hours,
      sim_min_mins: simLo,
      sim_max_mins: simHi,
      label: cleanStr(raw.sales_toast.label, base.sales_toast.label, 120) || base.sales_toast.label,
    };
  }

  if (raw.pdp && typeof raw.pdp === 'object') {
    const bullets = Array.isArray(raw.pdp.reassurance_bullets)
      ? raw.pdp.reassurance_bullets.slice(0, 8).map((s) => cleanStr(s, '', 160)).filter(Boolean)
      : base.pdp.reassurance_bullets;
    base.pdp = {
      show_reassurance: raw.pdp.show_reassurance !== false,
      show_back_in_stock: raw.pdp.show_back_in_stock !== false,
      show_reviews: raw.pdp.show_reviews !== false,
      show_wear_it_with: raw.pdp.show_wear_it_with !== false,
      show_wishlist: raw.pdp.show_wishlist !== false,
      show_colors: raw.pdp.show_colors !== false,
      show_qty: raw.pdp.show_qty !== false,
      show_size_guide: raw.pdp.show_size_guide !== false,
      select_size_label: cleanStr(raw.pdp.select_size_label, base.pdp.select_size_label, 48) || base.pdp.select_size_label,
      add_to_bag_label: cleanStr(raw.pdp.add_to_bag_label, base.pdp.add_to_bag_label, 48) || base.pdp.add_to_bag_label,
      size_guide_label: cleanStr(raw.pdp.size_guide_label, base.pdp.size_guide_label, 48) || base.pdp.size_guide_label,
      colour_label: cleanStr(raw.pdp.colour_label, base.pdp.colour_label, 40) || base.pdp.colour_label,
      size_label: cleanStr(raw.pdp.size_label, base.pdp.size_label, 40) || base.pdp.size_label,
      qty_label: cleanStr(raw.pdp.qty_label, base.pdp.qty_label, 40) || base.pdp.qty_label,
      fit_prefix: cleanStr(raw.pdp.fit_prefix, base.pdp.fit_prefix, 32) || base.pdp.fit_prefix,
      model_prefix: cleanStr(raw.pdp.model_prefix, base.pdp.model_prefix, 32) || base.pdp.model_prefix,
      wishlist_add_label: cleanStr(raw.pdp.wishlist_add_label, base.pdp.wishlist_add_label, 48) || base.pdp.wishlist_add_label,
      wishlist_saved_label: cleanStr(raw.pdp.wishlist_saved_label, base.pdp.wishlist_saved_label, 48) || base.pdp.wishlist_saved_label,
      low_stock_note: cleanStr(raw.pdp.low_stock_note, base.pdp.low_stock_note, 90) || base.pdp.low_stock_note,
      out_of_stock_note: cleanStr(raw.pdp.out_of_stock_note, base.pdp.out_of_stock_note, 60) || base.pdp.out_of_stock_note,
      size_guide_modal_title: cleanStr(raw.pdp.size_guide_modal_title, base.pdp.size_guide_modal_title, 48) || base.pdp.size_guide_modal_title,
      size_guide_modal_sub: cleanStr(raw.pdp.size_guide_modal_sub, base.pdp.size_guide_modal_sub, 200) || base.pdp.size_guide_modal_sub,
      details_heading: cleanStr(raw.pdp.details_heading, base.pdp.details_heading, 48) || base.pdp.details_heading,
      fabric_heading: cleanStr(raw.pdp.fabric_heading, base.pdp.fabric_heading, 48) || base.pdp.fabric_heading,
      shipping_heading: cleanStr(raw.pdp.shipping_heading, base.pdp.shipping_heading, 48) || base.pdp.shipping_heading,
      shipping_body_top: cleanStr(raw.pdp.shipping_body_top, base.pdp.shipping_body_top, 260) || base.pdp.shipping_body_top,
      shipping_body_bottom: cleanStr(raw.pdp.shipping_body_bottom, base.pdp.shipping_body_bottom, 260) || base.pdp.shipping_body_bottom,
      reassurance_bullets: bullets,
      wear_with_kicker: cleanStr(raw.pdp.wear_with_kicker, base.pdp.wear_with_kicker, 48) || base.pdp.wear_with_kicker,
      wear_with_heading: cleanStr(raw.pdp.wear_with_heading, base.pdp.wear_with_heading, 64) || base.pdp.wear_with_heading,
      reviews_kicker: cleanStr(raw.pdp.reviews_kicker, base.pdp.reviews_kicker, 48) || base.pdp.reviews_kicker,
      reviews_heading: cleanStr(raw.pdp.reviews_heading, base.pdp.reviews_heading, 64) || base.pdp.reviews_heading,
      write_review_label: cleanStr(raw.pdp.write_review_label, base.pdp.write_review_label, 48) || base.pdp.write_review_label,
      notify_kicker: cleanStr(raw.pdp.notify_kicker, base.pdp.notify_kicker, 64) || base.pdp.notify_kicker,
      notify_sub: cleanStr(raw.pdp.notify_sub, base.pdp.notify_sub, 160) || base.pdp.notify_sub,
      notify_button_label: cleanStr(raw.pdp.notify_button_label, base.pdp.notify_button_label, 48) || base.pdp.notify_button_label,
    };
  }

  if (raw.shop_copy && typeof raw.shop_copy === 'object') {
    const sc = raw.shop_copy;
    const bsc = base.shop_copy;
    base.shop_copy = {
      shop_kicker: cleanStr(sc.shop_kicker, bsc.shop_kicker, 60) || bsc.shop_kicker,
      shop_heading: cleanStr(sc.shop_heading, bsc.shop_heading, 60) || bsc.shop_heading,
      shop_intro: cleanStr(sc.shop_intro, bsc.shop_intro, 220) || bsc.shop_intro,
      shop_empty: cleanStr(sc.shop_empty, bsc.shop_empty, 120) || bsc.shop_empty,
      new_arrivals_kicker: cleanStr(sc.new_arrivals_kicker, bsc.new_arrivals_kicker, 60) || bsc.new_arrivals_kicker,
      new_arrivals_heading: cleanStr(sc.new_arrivals_heading, bsc.new_arrivals_heading, 60) || bsc.new_arrivals_heading,
      new_arrivals_sub: cleanStr(sc.new_arrivals_sub, bsc.new_arrivals_sub, 220) || bsc.new_arrivals_sub,
      gifts_kicker: cleanStr(sc.gifts_kicker, bsc.gifts_kicker, 60) || bsc.gifts_kicker,
      gifts_heading: cleanStr(sc.gifts_heading, bsc.gifts_heading, 60) || bsc.gifts_heading,
      gifts_intro: cleanStr(sc.gifts_intro, bsc.gifts_intro, 260) || bsc.gifts_intro,
      filter_button_label: cleanStr(sc.filter_button_label, bsc.filter_button_label, 32) || bsc.filter_button_label,
      sort_label: cleanStr(sc.sort_label, bsc.sort_label, 32) || bsc.sort_label,
      sort_featured: cleanStr(sc.sort_featured, bsc.sort_featured, 48) || bsc.sort_featured,
      sort_price_asc: cleanStr(sc.sort_price_asc, bsc.sort_price_asc, 48) || bsc.sort_price_asc,
      sort_price_desc: cleanStr(sc.sort_price_desc, bsc.sort_price_desc, 48) || bsc.sort_price_desc,
      sort_name: cleanStr(sc.sort_name, bsc.sort_name, 48) || bsc.sort_name,
      facet_category_label: cleanStr(sc.facet_category_label, bsc.facet_category_label, 48) || bsc.facet_category_label,
      facet_color_label: cleanStr(sc.facet_color_label, bsc.facet_color_label, 48) || bsc.facet_color_label,
      facet_size_label: cleanStr(sc.facet_size_label, bsc.facet_size_label, 48) || bsc.facet_size_label,
      facet_fit_label: cleanStr(sc.facet_fit_label, bsc.facet_fit_label, 48) || bsc.facet_fit_label,
      facet_availability_label: cleanStr(sc.facet_availability_label, bsc.facet_availability_label, 48) || bsc.facet_availability_label,
      in_stock_label: cleanStr(sc.in_stock_label, bsc.in_stock_label, 48) || bsc.in_stock_label,
      clear_all_label: cleanStr(sc.clear_all_label, bsc.clear_all_label, 32) || bsc.clear_all_label,
      done_label: cleanStr(sc.done_label, bsc.done_label, 32) || bsc.done_label,
      clear_filters_label: cleanStr(sc.clear_filters_label, bsc.clear_filters_label, 32) || bsc.clear_filters_label,
      gender_all_label: cleanStr(sc.gender_all_label, bsc.gender_all_label, 32) || bsc.gender_all_label,
      gender_women_label: cleanStr(sc.gender_women_label, bsc.gender_women_label, 32) || bsc.gender_women_label,
      gender_men_label: cleanStr(sc.gender_men_label, bsc.gender_men_label, 32) || bsc.gender_men_label,
      plp_default_sub: cleanStr(sc.plp_default_sub, bsc.plp_default_sub, 180) || bsc.plp_default_sub,
      plp_new_in_sub: cleanStr(sc.plp_new_in_sub, bsc.plp_new_in_sub, 180) || bsc.plp_new_in_sub,
      plp_empty_drop_title: cleanStr(sc.plp_empty_drop_title, bsc.plp_empty_drop_title, 80) || bsc.plp_empty_drop_title,
      plp_empty_drop_sub: cleanStr(sc.plp_empty_drop_sub, bsc.plp_empty_drop_sub, 160) || bsc.plp_empty_drop_sub,
      plp_empty_drop_cta: cleanStr(sc.plp_empty_drop_cta, bsc.plp_empty_drop_cta, 32) || bsc.plp_empty_drop_cta,
      journal_kicker: cleanStr(sc.journal_kicker, bsc.journal_kicker, 48) || bsc.journal_kicker,
      journal_heading: cleanStr(sc.journal_heading, bsc.journal_heading, 60) || bsc.journal_heading,
      journal_sub: cleanStr(sc.journal_sub, bsc.journal_sub, 180) || bsc.journal_sub,
      journal_read_label: cleanStr(sc.journal_read_label, bsc.journal_read_label, 32) || bsc.journal_read_label,
    };
  }

  if (raw.commerce_copy && typeof raw.commerce_copy === 'object') {
    const cc = raw.commerce_copy;
    const bcc = base.commerce_copy;
    base.commerce_copy = {
      drawer_title: cleanStr(cc.drawer_title, bcc.drawer_title, 60) || bcc.drawer_title,
      drawer_view_cart_label: cleanStr(cc.drawer_view_cart_label, bcc.drawer_view_cart_label, 48) || bcc.drawer_view_cart_label,
      drawer_checkout_label: cleanStr(cc.drawer_checkout_label, bcc.drawer_checkout_label, 48) || bcc.drawer_checkout_label,
      drawer_continue_label: cleanStr(cc.drawer_continue_label, bcc.drawer_continue_label, 48) || bcc.drawer_continue_label,
      drawer_upsell_heading: cleanStr(cc.drawer_upsell_heading, bcc.drawer_upsell_heading, 60) || bcc.drawer_upsell_heading,
      cart_kicker: cleanStr(cc.cart_kicker, bcc.cart_kicker, 48) || bcc.cart_kicker,
      cart_heading: cleanStr(cc.cart_heading, bcc.cart_heading, 48) || bcc.cart_heading,
      cart_checkout_label: cleanStr(cc.cart_checkout_label, bcc.cart_checkout_label, 48) || bcc.cart_checkout_label,
      cart_save_label: cleanStr(cc.cart_save_label, bcc.cart_save_label, 100) || bcc.cart_save_label,
      cart_empty_text: cleanStr(cc.cart_empty_text, bcc.cart_empty_text, 120) || bcc.cart_empty_text,
      cart_empty_cta: cleanStr(cc.cart_empty_cta, bcc.cart_empty_cta, 48) || bcc.cart_empty_cta,
      cart_summary_heading: cleanStr(cc.cart_summary_heading, bcc.cart_summary_heading, 48) || bcc.cart_summary_heading,
      cart_subtotal_label: cleanStr(cc.cart_subtotal_label, bcc.cart_subtotal_label, 32) || bcc.cart_subtotal_label,
      cart_shipping_label: cleanStr(cc.cart_shipping_label, bcc.cart_shipping_label, 32) || bcc.cart_shipping_label,
      cart_shipping_note: cleanStr(cc.cart_shipping_note, bcc.cart_shipping_note, 60) || bcc.cart_shipping_note,
      cart_total_label: cleanStr(cc.cart_total_label, bcc.cart_total_label, 40) || bcc.cart_total_label,
      cart_remove_label: cleanStr(cc.cart_remove_label, bcc.cart_remove_label, 32) || bcc.cart_remove_label,
      cart_saved_hint: cleanStr(cc.cart_saved_hint, bcc.cart_saved_hint, 90) || bcc.cart_saved_hint,
      checkout_kicker: cleanStr(cc.checkout_kicker, bcc.checkout_kicker, 48) || bcc.checkout_kicker,
      checkout_heading: cleanStr(cc.checkout_heading, bcc.checkout_heading, 48) || bcc.checkout_heading,
      checkout_lede: cleanStr(cc.checkout_lede, bcc.checkout_lede, 220) || bcc.checkout_lede,
      checkout_details_heading: cleanStr(cc.checkout_details_heading, bcc.checkout_details_heading, 48) || bcc.checkout_details_heading,
      checkout_address_heading: cleanStr(cc.checkout_address_heading, bcc.checkout_address_heading, 48) || bcc.checkout_address_heading,
      checkout_payment_heading: cleanStr(cc.checkout_payment_heading, bcc.checkout_payment_heading, 48) || bcc.checkout_payment_heading,
      checkout_payment_note: cleanStr(cc.checkout_payment_note, bcc.checkout_payment_note, 100) || bcc.checkout_payment_note,
      checkout_summary_heading: cleanStr(cc.checkout_summary_heading, bcc.checkout_summary_heading, 48) || bcc.checkout_summary_heading,
      checkout_coupon_label: cleanStr(cc.checkout_coupon_label, bcc.checkout_coupon_label, 32) || bcc.checkout_coupon_label,
      checkout_coupon_apply: cleanStr(cc.checkout_coupon_apply, bcc.checkout_coupon_apply, 32) || bcc.checkout_coupon_apply,
      checkout_submit_label: cleanStr(cc.checkout_submit_label, bcc.checkout_submit_label, 48) || bcc.checkout_submit_label,
      checkout_trust_note: cleanStr(cc.checkout_trust_note, bcc.checkout_trust_note, 160) || bcc.checkout_trust_note,
      lookup_heading: cleanStr(cc.lookup_heading, bcc.lookup_heading, 60) || bcc.lookup_heading,
      lookup_sub: cleanStr(cc.lookup_sub, bcc.lookup_sub, 200) || bcc.lookup_sub,
      lookup_button_label: cleanStr(cc.lookup_button_label, bcc.lookup_button_label, 48) || bcc.lookup_button_label,
      lookup_progress_heading: cleanStr(cc.lookup_progress_heading, bcc.lookup_progress_heading, 48) || bcc.lookup_progress_heading,
      lookup_tracking_heading: cleanStr(cc.lookup_tracking_heading, bcc.lookup_tracking_heading, 48) || bcc.lookup_tracking_heading,
      lookup_pay_now_label: cleanStr(cc.lookup_pay_now_label, bcc.lookup_pay_now_label, 40) || bcc.lookup_pay_now_label,
      success_heading: cleanStr(cc.success_heading, bcc.success_heading, 60) || bcc.success_heading,
      success_body: cleanStr(cc.success_body, bcc.success_body, 200) || bcc.success_body,
      success_note: cleanStr(cc.success_note, bcc.success_note, 220) || bcc.success_note,
      success_track_label: cleanStr(cc.success_track_label, bcc.success_track_label, 48) || bcc.success_track_label,
      success_shop_label: cleanStr(cc.success_shop_label, bcc.success_shop_label, 48) || bcc.success_shop_label,
      wishlist_heading: cleanStr(cc.wishlist_heading, bcc.wishlist_heading, 48) || bcc.wishlist_heading,
      wishlist_empty_text: cleanStr(cc.wishlist_empty_text, bcc.wishlist_empty_text, 160) || bcc.wishlist_empty_text,
      not_found_heading: cleanStr(cc.not_found_heading, bcc.not_found_heading, 32) || bcc.not_found_heading,
      not_found_body: cleanStr(cc.not_found_body, bcc.not_found_body, 140) || bcc.not_found_body,
      not_found_cta: cleanStr(cc.not_found_cta, bcc.not_found_cta, 48) || bcc.not_found_cta,
    };
  }

  if (raw.chrome_copy && typeof raw.chrome_copy === 'object') {
    const ch = raw.chrome_copy;
    const bch = base.chrome_copy;
    const cleanLinks = (arr, fallback) => {
      if (!Array.isArray(arr)) return fallback;
      const list = arr.slice(0, 8).map((l) => {
        const label = cleanStr(l?.label, '', 40);
        const href = safeHref(l?.href, '');
        return label && href ? { label, href } : null;
      }).filter(Boolean);
      return list.length ? list : fallback;
    };
    base.chrome_copy = {
      nav_women_label: cleanStr(ch.nav_women_label, bch.nav_women_label, 32) || bch.nav_women_label,
      nav_men_label: cleanStr(ch.nav_men_label, bch.nav_men_label, 32) || bch.nav_men_label,
      mega_women_heading: cleanStr(ch.mega_women_heading, bch.mega_women_heading, 40) || bch.mega_women_heading,
      mega_men_heading: cleanStr(ch.mega_men_heading, bch.mega_men_heading, 40) || bch.mega_men_heading,
      mega_explore_heading: cleanStr(ch.mega_explore_heading, bch.mega_explore_heading, 40) || bch.mega_explore_heading,
      explore_links: cleanLinks(ch.explore_links, bch.explore_links),
      drawer_extra_links: cleanLinks(ch.drawer_extra_links, bch.drawer_extra_links),
      search_kicker: cleanStr(ch.search_kicker, bch.search_kicker, 32) || bch.search_kicker,
      search_placeholder: cleanStr(ch.search_placeholder, bch.search_placeholder, 80) || bch.search_placeholder,
      search_empty_text: cleanStr(ch.search_empty_text, bch.search_empty_text, 120) || bch.search_empty_text,
      newsletter_placeholder: cleanStr(ch.newsletter_placeholder, bch.newsletter_placeholder, 60) || bch.newsletter_placeholder,
      newsletter_button_label: cleanStr(ch.newsletter_button_label, bch.newsletter_button_label, 32) || bch.newsletter_button_label,
      newsletter_success: cleanStr(ch.newsletter_success, bch.newsletter_success, 120) || bch.newsletter_success,
      quick_add_label: cleanStr(ch.quick_add_label, bch.quick_add_label, 32) || bch.quick_add_label,
      quick_added_label: cleanStr(ch.quick_added_label, bch.quick_added_label, 24) || bch.quick_added_label,
    };
  }

  if (raw.theme && typeof raw.theme === 'object') {
    const th = raw.theme;
    const bth = base.theme;
    const cleanHex = (val, fb) => (/^#[0-9a-f]{6}$/i.test(String(val || '').trim()) ? String(val).trim().toLowerCase() : fb);
    const cleanPx = (val, min, max, fb) => {
      const n = Number(val);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fb;
    };
    base.theme = {
      paper_color: cleanHex(th.paper_color, bth.paper_color),
      surface_color: cleanHex(th.surface_color, bth.surface_color),
      ink_color: cleanHex(th.ink_color, bth.ink_color),
      muted_color: cleanHex(th.muted_color, bth.muted_color),
      accent_color: cleanHex(th.accent_color, bth.accent_color),
      line_color: cleanHex(th.line_color, bth.line_color),
      footer_bg: cleanHex(th.footer_bg, bth.footer_bg),
      announce_bg: cleanHex(th.announce_bg, bth.announce_bg),
      announce_fg: cleanHex(th.announce_fg, bth.announce_fg),
      button_radius_px: cleanPx(th.button_radius_px, 0, 24, bth.button_radius_px),
      container_width_px: cleanPx(th.container_width_px, 1100, 1680, bth.container_width_px),
      display_font: ['inter-tight', 'cormorant', 'playfair', 'dm-serif', 'system'].includes(th.display_font) ? th.display_font : bth.display_font,
      body_font: ['inter', 'dm-sans', 'lato', 'system'].includes(th.body_font) ? th.body_font : bth.body_font,
      header_transparent_hero: th.header_transparent_hero !== false,
    };
  }

  if (raw.size_guides && typeof raw.size_guides === 'object') {
    const sg = raw.size_guides;
    if (sg.note !== undefined) {
      base.size_guides.note = cleanStr(sg.note, base.size_guides.note, 260) || base.size_guides.note;
    }
    if (sg.templates && typeof sg.templates === 'object') {
      Object.entries(sg.templates).slice(0, 20).forEach(([rawKey, src]) => {
        const tk = String(rawKey || '').toLowerCase().trim().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
        if (!tk || !src || typeof src !== 'object') return;
        const def = base.size_guides.templates[tk] || {
          key: tk,
          label: tk.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
          sizes: ['S', 'M', 'L', 'XL'],
          diagram: '/images/size-guides/tops.svg',
          rows: [],
          points: [],
        };
        const sizes = Array.isArray(src.sizes)
          ? src.sizes.map((s) => cleanStr(s, '', 16)).filter(Boolean).slice(0, 14)
          : def.sizes;
        const finalSizes = sizes.length ? sizes : def.sizes;
        const rows = Array.isArray(src.rows)
          ? src.rows.slice(0, 12).map((r) => {
              if (!r || typeof r !== 'object') return null;
              const label = cleanStr(r.label, '', 60);
              if (!label) return null;
              const values = {};
              finalSizes.forEach((sz) => {
                const v = r.values && r.values[sz];
                values[sz] = {
                  cm: cleanStr(v?.cm ?? '', '—', 24) || '—',
                  inch: cleanStr(v?.inch ?? '', '—', 24) || '—',
                };
              });
              return { label, values };
            }).filter(Boolean)
          : def.rows;
        const points = Array.isArray(src.points)
          ? src.points.slice(0, 10).map((pt, pi) => {
              if (!pt || typeof pt !== 'object') return null;
              const code = cleanStr(pt.code, String.fromCharCode(65 + pi), 4) || String.fromCharCode(65 + pi);
              const title = cleanStr(pt.title, '', 60);
              const desc = cleanStr(pt.desc, '', 360);
              return (title || desc) ? { code, title, desc } : null;
            }).filter(Boolean)
          : def.points;
        const categories = Array.isArray(src.categories)
          ? src.categories.map((c) => cleanStr(c, '', 48).toLowerCase()).filter(Boolean).slice(0, 16)
          : (Array.isArray(def.categories) ? def.categories : []);
        base.size_guides.templates[tk] = {
          key: tk,
          label: cleanStr(src.label, def.label, 60) || def.label,
          sizes: finalSizes,
          diagram: safeUrlOrData(src.diagram, def.diagram),
          rows: rows.length || !def.rows.length ? rows : def.rows,
          points: points.length || !def.points.length ? points : def.points,
          ...(categories.length ? { categories } : {}),
        };
      });
    }
  }

  return base;
}

/**
 * Resolves the effective storefront layout for public visitors:
 * - Honors admin-authenticated previewDraft when requested
 * - Checks if any preset has an active schedule (start_at <= now <= end_at) and applies it
 */
export function resolveEffectiveStorefrontConfig(rows = [], { previewDraft = false, nowMs = Date.now() } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  if (previewDraft) {
    const draftRow = list.find((r) => r.id === 'draft');
    if (draftRow?.config_json) {
      try {
        return { config: normalizeStorefrontConfig(JSON.parse(draftRow.config_json)), source: 'draft' };
      } catch {}
    }
  }

  const scheduledPreset = list
    .filter((r) => r.id && r.id.startsWith('preset:') && r.config_json)
    .map((r) => {
      try {
        const parsed = JSON.parse(r.config_json);
        return { row: r, parsed, schedule: parsed?._schedule || null };
      } catch {
        return null;
      }
    })
    .filter((x) => x && x.schedule && (x.schedule.start_at || x.schedule.end_at) && isWithinSchedule(x.schedule, nowMs))
    .sort((a, b) => (Date.parse(b.schedule.start_at || 0) || 0) - (Date.parse(a.schedule.start_at || 0) || 0))[0];

  if (scheduledPreset) {
    return {
      config: normalizeStorefrontConfig(scheduledPreset.parsed),
      source: scheduledPreset.row.id,
    };
  }

  const activeRow = list.find((r) => r.id === 'active');
  if (activeRow?.config_json) {
    try {
      return { config: normalizeStorefrontConfig(JSON.parse(activeRow.config_json)), source: 'active' };
    } catch {}
  }

  return { config: cloneDefaultStorefrontConfig(), source: 'default' };
}

export async function ensureStorefrontLayoutTable(db) {
  if (!db || typeof db.prepare !== 'function') return;
  try {
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS storefront_layout (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        config_json TEXT NOT NULL,
        active_preset TEXT NOT NULL DEFAULT 'default',
        updated_at TEXT NOT NULL
      )`
    ).run();
  } catch (err) {
    console.warn('[STOREFRONT] ensureStorefrontLayoutTable warning:', err && err.message ? err.message : err);
  }
}
