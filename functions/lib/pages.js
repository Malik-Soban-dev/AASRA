/**
 * Unified Dynamic Pages CMS (built-in storefront pages + user-created custom pages).
 * Supports clean root URLs (/eid-edit, /summer-linen), /campaign/<slug>, and live overrides
 * for all built-in Astro pages (/about, /faq, /shipping, /privacy, /women, /men, /, etc.).
 */

import { sanitizeString } from './validation.js';
import { sanitizePostHtml, cleanSafeUrl } from './posts.js';
import { normalizeBlock } from './storefront.js';

export const RESERVED_PAGE_SLUGS = new Set([
  'api', 'admin', 'product', 'products', 'journal', 'blog', 'campaign', 'category',
  'women', 'men', 'images', 'assets', 'data', 'cart', 'checkout', 'wishlist',
  'order-lookup', 'order-success', 'pay-balance', 'payment-cancelled', 'sitemap', 'robots', '404',
]);

export const BUILTIN_SITE_PAGES = [
  {
    slug: 'home',
    path: '/',
    title: 'Homepage',
    page_group: 'Core Landings',
    page_type: 'builder',
    studio_key: 'home',
    kicker: 'New Season',
    subtitle: 'Handloom linen, natural dyes and small runs, made close to home in Pakistan.',
    hero_img: '/images/look/banner-runway.jpg',
    seo_title: 'AASRA — Wear the slow made',
    seo_description: 'Handloom linen, natural dyes and small runs, made close to home in Pakistan.',
    default_html: '',
  },
  {
    slug: 'women',
    path: '/women',
    title: 'Women Landing',
    page_group: 'Core Landings',
    page_type: 'builder',
    studio_key: 'women',
    kicker: 'Women',
    subtitle: 'Dresses, kurtas, denim and knitwear in handloom cotton, silk and linen.',
    hero_img: '/images/look/hero-women.jpg',
    seo_title: 'Women — AASRA',
    seo_description: 'Womenswear in handloom cotton, silk and linen — made slowly in Pakistan.',
    default_html: '',
  },
  {
    slug: 'men',
    path: '/men',
    title: 'Men Landing',
    page_group: 'Core Landings',
    page_type: 'builder',
    studio_key: 'men',
    kicker: 'Men',
    subtitle: 'Workwear shirts, kurtas, denim and merino-cotton knitwear made in Pakistan.',
    hero_img: '/images/look/hero-men.jpg',
    seo_title: 'Men — AASRA',
    seo_description: 'Menswear shirts, kurtas, denim and knitwear — woven slowly in Pakistan.',
    default_html: '',
  },
  {
    slug: 'new-arrivals',
    path: '/new-arrivals',
    title: 'New Arrivals',
    page_group: 'Shopping & Catalog',
    page_type: 'functional',
    kicker: 'Just arrived',
    subtitle: 'The newest pieces to reach our shelves — small batches, each one counted.',
    hero_img: '/images/campaign/explore-collection.webp',
    seo_title: 'New Arrivals — AASRA',
    seo_description: 'Just arrived at AASRA — the newest small-batch handloom clothing, linen, and cotton pieces made in Pakistan.',
    default_html: '<p>The newest small-batch handloom pieces to reach our shelves — cut in limited runs and numbered by season.</p>',
  },
  {
    slug: 'shop',
    path: '/shop',
    title: 'Shop All',
    page_group: 'Shopping & Catalog',
    page_type: 'functional',
    kicker: 'Full Archive',
    subtitle: 'Every piece across Women and Men — filter by category, colour, size and price.',
    hero_img: '/images/look/banner-runway.jpg',
    seo_title: 'Shop All — AASRA',
    seo_description: 'Explore the complete AASRA collection of handloom dresses, kurtas, shirts, denim, knitwear and footwear.',
    default_html: '',
  },
  {
    slug: 'gifts',
    path: '/gifts',
    title: 'Gift Selection',
    page_group: 'Shopping & Catalog',
    page_type: 'functional',
    kicker: 'Gifting',
    subtitle: 'Considered handloom gifts wrapped in natural linen, payable online across Pakistan in PKR.',
    hero_img: '/images/campaign/gifts-table.webp',
    seo_title: 'Gift Selection — AASRA',
    seo_description: 'Considered handloom gifts wrapped in natural linen, payable online across Pakistan in PKR.',
    default_html: '<p>Every gift arrives wrapped in unbleached linen with cotton twine and a handwritten note at no extra charge.</p>',
  },
  {
    slug: 'cart',
    path: '/cart',
    title: 'Shopping Bag',
    page_group: 'Shopping & Catalog',
    page_type: 'functional',
    kicker: 'Your bag',
    subtitle: 'Review your selected pieces, shipping estimate, and checkout.',
    hero_img: '',
    seo_title: 'Bag — AASRA',
    seo_description: 'Your AASRA shopping bag.',
    noindex: true,
    show_in_sitemap: false,
    default_html: '',
  },
  {
    slug: 'checkout',
    path: '/checkout',
    title: 'Checkout',
    page_group: 'Shopping & Catalog',
    page_type: 'functional',
    kicker: 'Checkout',
    subtitle: 'Guest checkout — pay securely online via Safepay across Pakistan.',
    hero_img: '',
    seo_title: 'Checkout — AASRA',
    seo_description: 'Secure online checkout at AASRA.',
    noindex: true,
    show_in_sitemap: false,
    default_html: '',
  },
  {
    slug: 'wishlist',
    path: '/wishlist',
    title: 'Wishlist',
    page_group: 'Shopping & Catalog',
    page_type: 'functional',
    kicker: 'Saved Pieces',
    subtitle: 'Your saved handloom pieces — ready when you are.',
    hero_img: '',
    seo_title: 'Wishlist — AASRA',
    seo_description: 'Your saved AASRA wishlist.',
    noindex: true,
    show_in_sitemap: false,
    default_html: '',
  },
  {
    slug: 'about',
    path: '/about',
    title: 'Our Story',
    page_group: 'Brand & Editorial',
    page_type: 'editorial',
    kicker: 'Our story',
    subtitle: 'Handloom clothing for women and men, made slowly in Pakistan from natural fibres at honest prices.',
    hero_img: '/images/campaign/story-artisan.webp',
    seo_title: 'Our Story — AASRA',
    seo_description: 'AASRA — handloom clothing for women and men, made slowly in Pakistan from natural fibres at honest prices.',
    default_html: `<blockquote>"We make few things, carefully, from materials that age well — and we sell them at honest prices, to homes that will actually use them."</blockquote>
<p>AASRA means shelter, support, refuge. Every piece we make is designed to serve that idea: quiet, useful, lasting.</p>
<h2>01 · Natural materials</h2>
<p>Pure linen, handwoven cotton, raw silk, and low-impact dyes. No shortcuts, no synthetic blends that pretend. Materials chosen to soften and improve with years of wear.</p>
<h2>02 · Honest construction</h2>
<p>Every garment is cut in small batches and finished in single-tailor rooms with French seams and natural horn or shell buttons — construction you can inspect up close.</p>
<h2>03 · Quiet prices</h2>
<p>Luxury without showroom markup theatre. Everything priced transparently in PKR, payable securely online, and backed by 7-day returns.</p>`,
  },
  {
    slug: 'responsibility',
    path: '/responsibility',
    title: 'Responsibility',
    page_group: 'Brand & Editorial',
    page_type: 'editorial',
    kicker: 'Responsibility',
    subtitle: 'How we work: materials, makers, fair pricing, and honest service.',
    hero_img: '/images/campaign/story-artisan.webp',
    seo_title: 'Responsibility — AASRA',
    seo_description: 'How AASRA works: materials, makers, fair pricing, and honest service.',
    default_html: `<p>A store is a set of choices. We choose slow production over volume, natural materials over synthetics, fair prices over theatre, and clarity over fine print.</p>
<h2>Small-batch regional production</h2>
<p>We work directly with weavers, dyers, and tailors across Pakistan, producing numbered runs rather than seasonal surplus.</p>
<h2>Zero showroom bloat</h2>
<p>By operating exclusively online across Pakistan, we invest in better cloth and fair artisan wages instead of retail rent.</p>`,
  },
  {
    slug: 'services',
    path: '/services',
    title: 'Services',
    page_group: 'Brand & Editorial',
    page_type: 'editorial',
    kicker: 'Atelier Services',
    subtitle: 'Gift wrapping, nationwide courier dispatch, video sizing consultations, and amanah-backed online payments.',
    hero_img: '',
    seo_title: 'Services — AASRA',
    seo_description: 'Gift wrapping, nationwide TCS shipping, video consultations, and online payment protection at AASRA.',
    default_html: `<h2>01 · Packaging & gift wrapping</h2>
<p>Every piece arrives in protective, considered packaging. For gifts, we wrap in natural linen with cotton twine and add a handwritten note at no charge — mention it in your order notes at checkout.</p>
<h2>02 · Shipping & delivery</h2>
<p>We deliver across Pakistan via TCS. Dispatch within 2 business days of payment confirmation, delivery in 2–7 days by city.</p>
<h2>03 · Online payment only (no COD) — our amanah</h2>
<p>All orders are prepaid online via Safepay (cards, Raast, mobile wallets). Every rupee paid is treated as an amanah and protected by our 7-day return &amp; full refund guarantee.</p>`,
  },
  {
    slug: 'journal',
    path: '/journal',
    title: 'The Journal',
    page_group: 'Brand & Editorial',
    page_type: 'functional',
    kicker: 'Notes & Essays',
    subtitle: 'Stories on handloom textiles, natural dyes, garment care, and slow dressing in Pakistan.',
    hero_img: '',
    seo_title: 'The Journal — AASRA',
    seo_description: 'Essays, craft notes, and garment care guides from the AASRA editorial team.',
    default_html: '',
  },
  {
    slug: 'contact',
    path: '/contact',
    title: 'Contact Us',
    page_group: 'Help & Customer Care',
    page_type: 'functional',
    kicker: 'May we help you?',
    subtitle: 'Questions about an order, sizing, or delivery? Our online team answers within the day.',
    hero_img: '',
    seo_title: 'Contact Us — AASRA',
    seo_description: 'Reach the AASRA online concierge — orders, sizing, deliveries, or returns.',
    default_html: '',
  },
  {
    slug: 'faq',
    path: '/faq',
    title: 'Frequently Asked Questions',
    page_group: 'Help & Customer Care',
    page_type: 'editorial',
    kicker: 'Help',
    subtitle: 'Answers on online payments, TCS shipping, sizing, care, and 7-day returns.',
    hero_img: '',
    seo_title: 'FAQ — AASRA',
    seo_description: 'Frequently asked questions about AASRA ordering, Safepay online checkout, TCS shipping, and returns.',
    default_html: `<h2>Why do you not offer Cash on Delivery (COD)?</h2>
<p>We keep every piece small-batch and ship nationwide at honest prices without inflating costs for unconfirmed COD returns. All orders are prepaid online via Safepay (cards, Raast, or mobile wallets). Every rupee is our <strong>amanah</strong> — backed by tracked TCS shipping and our 7-day full refund guarantee.</p>
<h2>Is my online payment safe?</h2>
<p>Yes. Your card or wallet credentials never touch our servers — payments are processed on Safepay's encrypted, PCI-compliant checkout, and an itemized invoice is emailed to you upon payment.</p>
<h2>How fast do you ship?</h2>
<p>Orders are dispatched within 2 business days via TCS courier and arrive in 2–7 days depending on your city.</p>
<h2>What is your return &amp; exchange policy?</h2>
<p>Unused items with original tags may be returned or exchanged within 7 days of delivery for a full refund to your original payment method.</p>`,
  },
  {
    slug: 'shipping',
    path: '/shipping',
    title: 'Shipping & Delivery',
    page_group: 'Help & Customer Care',
    page_type: 'editorial',
    kicker: 'Delivery',
    subtitle: 'Across Pakistan via TCS — dispatch in 2 business days, honest rates by city.',
    hero_img: '',
    seo_title: 'Shipping Information — AASRA',
    seo_description: 'Shipping rates, delivery estimates, and courier information for Pakistan.',
    default_html: `<p>Every order is packed in protective, considered packaging and dispatched within <strong>2 business days</strong> of payment confirmation. Delivery takes <strong>2–7 days</strong> depending on your city, with tracking provided the moment your order ships.</p>
<h2>Courier coverage across Pakistan</h2>
<ul>
  <li><strong>Karachi, Lahore &amp; Islamabad:</strong> 2–3 business days after dispatch</li>
  <li><strong>Major regional cities:</strong> 3–5 business days after dispatch</li>
  <li><strong>Remote areas:</strong> 5–7 business days via TCS</li>
</ul>
<p><strong>Online payment only — no Cash on Delivery (COD).</strong> Pay securely online in advance; your money is our amanah, backed by tracked shipping and our 7-day return &amp; refund policy.</p>`,
  },
  {
    slug: 'return-policy',
    path: '/return-policy',
    title: 'Returns & Exchanges',
    page_group: 'Help & Customer Care',
    page_type: 'editorial',
    kicker: 'Customer Care',
    subtitle: 'Straightforward 7-day returns and size exchanges — your payment is our amanah.',
    hero_img: '',
    seo_title: 'Return & Refund Policy — AASRA',
    seo_description: 'Return and refund terms — your money is our amanah.',
    default_html: `<p>Every online payment you make with AASRA is our <strong>amanah</strong>. Because we do not offer Cash on Delivery, we stand firmly behind straightforward returns and full refunds.</p>
<h2>Return window</h2>
<ul>
  <li>Returns accepted within <strong>7 days of delivery</strong>.</li>
  <li>Items must be unused, unwashed, and in original packaging with all tags.</li>
  <li>We do not accept returns on final-sale or clearance items (marked on the product page).</li>
</ul>
<h2>Refund method and timeline</h2>
<ul>
  <li>Refunds are issued to the <strong>original payment method</strong> after we receive and inspect the returned item.</li>
  <li>Refunds typically appear within <strong>7–14 business days</strong>, depending on your bank or card issuer.</li>
</ul>`,
  },
  {
    slug: 'size-guide',
    path: '/size-guide',
    title: 'Size & Care Guide',
    page_group: 'Help & Customer Care',
    page_type: 'editorial',
    kicker: 'Guides',
    subtitle: 'Measure twice, order once — garment sizing and handloom care tips.',
    hero_img: '',
    seo_title: 'Size & Care Guide — AASRA',
    seo_description: 'How to choose the right AASRA size and care for handloom cotton, linen, and raw silk.',
    default_html: `<h2>Choosing your fit</h2>
<p>Our silhouettes are cut with comfortable ease for warm Pakistani summers and breathable layering. If you sit between two sizes, choose the smaller size for a closer line or the larger size for a relaxed drape.</p>
<h2>Caring for handloom &amp; natural fibres</h2>
<ul>
  <li>Cold gentle hand wash or delicate cycle with mild detergent.</li>
  <li>Dry in shade to preserve natural vegetable and indigo dyes.</li>
  <li>Steam or press on medium heat while slightly damp.</li>
</ul>`,
  },
  {
    slug: 'order-lookup',
    path: '/order-lookup',
    title: 'Order Lookup',
    page_group: 'Help & Customer Care',
    page_type: 'functional',
    kicker: 'Track Order',
    subtitle: 'Check your order status, invoice receipt, and courier tracking number.',
    hero_img: '',
    seo_title: 'Order Lookup — AASRA',
    seo_description: 'Track your AASRA order status and TCS courier tracking using your order ID and phone number.',
    default_html: '',
  },
  {
    slug: 'order-success',
    path: '/order-success',
    title: 'Order Confirmation',
    page_group: 'Help & Customer Care',
    page_type: 'functional',
    kicker: 'Order Received',
    subtitle: 'Thank you for your order — confirmation and dispatch updates.',
    hero_img: '',
    seo_title: 'Order Received — AASRA',
    seo_description: 'Order confirmation at AASRA.',
    noindex: true,
    show_in_sitemap: false,
    default_html: '',
  },
  {
    slug: '404',
    path: '/404',
    title: '404 Not Found',
    page_group: 'Help & Customer Care',
    page_type: 'functional',
    kicker: 'Not Found',
    subtitle: 'We could not find that page.',
    hero_img: '',
    seo_title: 'Page Not Found — AASRA',
    seo_description: 'Page not found on AASRA.',
    noindex: true,
    show_in_sitemap: false,
    default_html: '',
  },
  {
    slug: 'boutiques',
    path: '/boutiques',
    title: 'Nationwide Delivery Areas',
    page_group: 'Help & Customer Care',
    page_type: 'editorial',
    kicker: 'Online Atelier',
    subtitle: 'Exclusively online — no showroom markups, delivered across Pakistan city by city.',
    hero_img: '/images/campaign/story-artisan.webp',
    seo_title: 'Online Atelier & Delivery Areas — AASRA',
    seo_description: 'AASRA operates exclusively online across Pakistan — honest pricing with nationwide TCS delivery.',
    default_html: `<p>AASRA operates exclusively online so you never pay for flagship showroom rent. We deliver to every major city and town across Pakistan via TCS within 2–7 business days.</p>`,
  },
  {
    slug: 'appointment',
    path: '/appointment',
    title: 'Video Styling Consultation',
    page_group: 'Help & Customer Care',
    page_type: 'functional',
    kicker: 'Online concierge',
    subtitle: 'Exclusively online — book a private video call for sizing, fabric close-ups, or gifting advice.',
    hero_img: '',
    seo_title: 'Video Styling Consultation — AASRA',
    seo_description: 'Book a private online video consultation with AASRA for sizing, fabric walkthroughs, and gifting.',
    default_html: '',
  },
  {
    slug: 'privacy',
    path: '/privacy',
    title: 'Privacy Policy',
    page_group: 'Policies & Legal',
    page_type: 'editorial',
    kicker: 'Legal',
    subtitle: 'How AASRA collects, uses, and protects your personal information.',
    hero_img: '',
    seo_title: 'Privacy Policy — AASRA',
    seo_description: 'How we collect, use, and protect your data.',
    default_html: `<p><strong>Controller:</strong> AASRA, Pakistan · Email: orders@aasra.shop</p>
<h2>1. Information we collect</h2>
<ul>
  <li><strong>Order data:</strong> name, email, phone number, city, shipping address, and order notes.</li>
  <li><strong>Payment data:</strong> we do <strong>not</strong> collect or store card details. Payments are processed by Safepay on encrypted hosted checkout.</li>
  <li><strong>Newsletter data:</strong> email address, stored with your consent.</li>
</ul>
<h2>2. How we use your data</h2>
<p>We use your details solely to process and deliver orders, send invoices and tracking updates, and improve our storefront experience.</p>`,
  },
  {
    slug: 'terms',
    path: '/terms',
    title: 'Terms of Service',
    page_group: 'Policies & Legal',
    page_type: 'editorial',
    kicker: 'Legal',
    subtitle: 'Terms of service for shopping at AASRA.',
    hero_img: '',
    seo_title: 'Terms of Service — AASRA',
    seo_description: 'Terms of service for shopping at AASRA.',
    default_html: `<p>By placing an order on AASRA you agree to these terms. We sell clothing and essentials to customers across Pakistan. Payment is online only — no Cash on Delivery.</p>
<h2>Pricing</h2>
<p>All prices are in PKR and confirmed at checkout.</p>
<h2>Orders</h2>
<p>An order is confirmed once online payment is received and verified. We reserve the right to cancel and fully refund orders in case of stock unavailability or suspected fraud.</p>`,
  },
  {
    slug: 'shipping-policy',
    path: '/shipping-policy',
    title: 'Shipping Policy',
    page_group: 'Policies & Legal',
    page_type: 'editorial',
    kicker: 'Legal',
    subtitle: 'Shipping rates and delivery terms across Pakistan.',
    hero_img: '',
    seo_title: 'Shipping & Delivery Policy — AASRA',
    seo_description: 'Shipping rates and delivery terms across Pakistan.',
    default_html: `<h2>Courier and coverage</h2>
<ul>
  <li><strong>Courier:</strong> TCS across Pakistan.</li>
  <li>We ship to all major cities in Pakistan. City-based flat rates are shown at checkout.</li>
</ul>
<h2>Dispatch and delivery times</h2>
<ul>
  <li><strong>Dispatch:</strong> within 2 business days of online payment confirmation.</li>
  <li><strong>Delivery estimate:</strong> 2–7 days depending on city.</li>
</ul>`,
  },
  {
    slug: 'deposit-policy',
    path: '/deposit-policy',
    title: 'Payment & Cancellation Policy',
    page_group: 'Policies & Legal',
    page_type: 'editorial',
    kicker: 'Legal',
    subtitle: 'Online prepaid payment policy, no-COD notice, and cancellation terms.',
    hero_img: '',
    seo_title: 'Payment & Cancellation Policy — AASRA',
    seo_description: 'Online prepaid payment policy, no-COD notice, and cancellation terms.',
    default_html: `<p>AASRA operates exclusively online across Pakistan. <strong>We do not provide Cash on Delivery (COD).</strong> All orders are paid in full online via Safepay (debit/credit cards, Raast, and mobile wallets).</p>
<h2>Your money is our amanah</h2>
<ul>
  <li>Every rupee paid is held as an <strong>amanah (sacred trust)</strong> until your order reaches you safely.</li>
  <li>Card or wallet details never touch our servers — payments run on Safepay's PCI-compliant checkout.</li>
</ul>`,
  },
  {
    slug: 'cookie-policy',
    path: '/cookie-policy',
    title: 'Cookie Policy',
    page_group: 'Policies & Legal',
    page_type: 'editorial',
    kicker: 'Legal',
    subtitle: 'Essential cookies and privacy-friendly analytics.',
    hero_img: '',
    seo_title: 'Cookie Policy — AASRA',
    seo_description: 'Cookie and tracking information.',
    default_html: `<p>AASRA uses essential cookies for the shopping bag and session, and privacy-friendly web analytics. We do not use intrusive third-party advertising trackers by default.</p>`,
  },
  {
    slug: 'accessibility',
    path: '/accessibility',
    title: 'Accessibility Statement',
    page_group: 'Policies & Legal',
    page_type: 'editorial',
    kicker: 'Inclusion',
    subtitle: 'Our commitment to WCAG 2.1 Level AA and Section 508 accessibility.',
    hero_img: '',
    seo_title: 'Accessibility Statement — AASRA',
    seo_description: 'Accessibility information for AASRA.',
    default_html: `<p>AASRA is committed to an accessible shopping experience for everyone. We follow WCAG 2.1 Level AA and U.S. Section 508 accessibility standards, including skip links, full keyboard navigation, descriptive alt text, and accessible form controls.</p>
<p>If you encounter an accessibility barrier, please email <a href="mailto:orders@aasra.shop">orders@aasra.shop</a>.</p>`,
  },
];

export const BUILTIN_BY_SLUG = new Map(BUILTIN_SITE_PAGES.map((p) => [p.slug, p]));
export const BUILTIN_BY_PATH = new Map(BUILTIN_SITE_PAGES.map((p) => [normalizePagePath(p.path), p]));

export function normalizePagePath(raw) {
  let p = String(raw || '').trim().split('?')[0].split('#')[0];
  if (!p) return '/';
  if (!p.startsWith('/')) p = '/' + p;
  p = p.replace(/\/{2,}/g, '/');
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p.toLowerCase();
}

export function slugifyPageSlug(raw, fallback = 'page') {
  const s = String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/^\/+/, '')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return s || fallback;
}

export async function ensureSitePagesTable(db) {
  if (!db) return;
  try {
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS site_pages (
        slug TEXT PRIMARY KEY,
        path TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        page_type TEXT NOT NULL DEFAULT 'custom',
        status TEXT NOT NULL DEFAULT 'published',
        kicker TEXT NOT NULL DEFAULT '',
        subtitle TEXT NOT NULL DEFAULT '',
        hero_img TEXT NOT NULL DEFAULT '',
        content_html TEXT NOT NULL DEFAULT '',
        blocks_json TEXT NOT NULL DEFAULT '[]',
        seo_title TEXT NOT NULL DEFAULT '',
        seo_description TEXT NOT NULL DEFAULT '',
        seo_keywords TEXT NOT NULL DEFAULT '',
        og_image TEXT NOT NULL DEFAULT '',
        noindex INTEGER NOT NULL DEFAULT 0,
        show_in_sitemap INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_site_pages_path ON site_pages(path)').run();
  } catch (err) {
    console.warn('[PAGES] ensureSitePagesTable failed:', err && err.message ? err.message : err);
  }
}

export function normalizePageBlocks(rawBlocks) {
  if (!Array.isArray(rawBlocks)) return [];
  return rawBlocks.slice(0, 24).map((b, i) => normalizeBlock(b, i)).filter(Boolean);
}

export function formatSitePageRow(row) {
  if (!row) return null;
  let blocks = [];
  try {
    const parsed = JSON.parse(row.blocks_json || '[]');
    if (Array.isArray(parsed)) blocks = normalizePageBlocks(parsed);
  } catch {}
  const builtin = BUILTIN_BY_SLUG.get(row.slug) || BUILTIN_BY_PATH.get(normalizePagePath(row.path));
  return {
    slug: row.slug,
    path: normalizePagePath(row.path || `/${row.slug}`),
    title: row.title || builtin?.title || row.slug,
    page_type: builtin ? builtin.page_type : (row.page_type || 'custom'),
    page_group: builtin ? builtin.page_group : 'Custom Pages',
    studio_key: builtin?.studio_key || '',
    is_builtin: Boolean(builtin),
    is_customized: true,
    status: ['published', 'draft', 'trash'].includes(row.status) ? row.status : 'published',
    kicker: row.kicker || '',
    subtitle: row.subtitle || '',
    hero_img: row.hero_img || '',
    content_html: row.content_html || '',
    blocks,
    seo_title: row.seo_title || '',
    seo_description: row.seo_description || '',
    seo_keywords: row.seo_keywords || '',
    og_image: row.og_image || '',
    noindex: Number(row.noindex) === 1,
    show_in_sitemap: Number(row.show_in_sitemap) !== 0,
    updated_at: row.updated_at || '',
  };
}

export function mergeSitePages(dbRows = [], customCampaignPages = []) {
  const rowBySlug = new Map();
  for (const r of dbRows || []) {
    const f = formatSitePageRow(r);
    if (f) rowBySlug.set(f.slug, f);
  }

  const result = [];
  const seenPaths = new Set();

  for (const bp of BUILTIN_SITE_PAGES) {
    const over = rowBySlug.get(bp.slug);
    if (over) {
      result.push({
        ...bp,
        ...over,
        is_builtin: true,
        is_customized: true,
        page_group: bp.page_group,
        page_type: bp.page_type,
        studio_key: bp.studio_key || '',
        default_html: bp.default_html || '',
      });
    } else {
      result.push({
        slug: bp.slug,
        path: bp.path,
        title: bp.title,
        page_group: bp.page_group,
        page_type: bp.page_type,
        studio_key: bp.studio_key || '',
        is_builtin: true,
        is_customized: false,
        status: 'published',
        kicker: bp.kicker || '',
        subtitle: bp.subtitle || '',
        hero_img: bp.hero_img || '',
        content_html: bp.default_html || '',
        default_html: bp.default_html || '',
        blocks: [],
        seo_title: bp.seo_title || '',
        seo_description: bp.seo_description || '',
        seo_keywords: '',
        og_image: bp.hero_img || '',
        noindex: Boolean(bp.noindex),
        show_in_sitemap: bp.show_in_sitemap !== false,
        updated_at: '',
      });
    }
    seenPaths.add(normalizePagePath(bp.path));
    rowBySlug.delete(bp.slug);
  }

  // Remaining custom pages stored in site_pages D1 table
  for (const cp of rowBySlug.values()) {
    seenPaths.add(normalizePagePath(cp.path));
    result.push({
      ...cp,
      is_builtin: false,
      is_customized: true,
      page_group: 'Custom Pages',
      page_type: cp.page_type || 'custom',
    });
  }

  // Legacy Studio custom_pages (/campaign/<slug>) that haven't been shadowed
  for (const leg of customCampaignPages || []) {
    if (!leg || !leg.slug) continue;
    const legPath = normalizePagePath(`/campaign/${leg.slug}`);
    if (seenPaths.has(legPath)) continue;
    seenPaths.add(legPath);
    result.push({
      slug: `campaign:${leg.slug}`,
      campaign_slug: leg.slug,
      path: legPath,
      title: leg.title || leg.slug,
      page_group: 'Custom Pages',
      page_type: 'campaign',
      is_builtin: false,
      is_customized: true,
      status: leg.enabled === false ? 'draft' : 'published',
      kicker: 'Campaign',
      subtitle: leg.description || '',
      hero_img: leg.og_image || '',
      content_html: '',
      blocks: Array.isArray(leg.blocks) ? leg.blocks : [],
      seo_title: leg.title ? `${leg.title} — AASRA` : '',
      seo_description: leg.description || '',
      seo_keywords: '',
      og_image: leg.og_image || '',
      noindex: false,
      show_in_sitemap: true,
      updated_at: '',
    });
  }

  return result;
}

export function sanitizePagePayload(body, existingBuiltin = null) {
  const title = sanitizeString(String(body.title || ''), 120);
  if (!title) return { error: 'Page title is required' };

  let slug = '';
  let path = '';
  if (existingBuiltin) {
    slug = existingBuiltin.slug;
    path = normalizePagePath(existingBuiltin.path);
  } else {
    slug = slugifyPageSlug(body.slug || title, '');
    if (!slug) return { error: 'Enter a valid URL slug (letters, numbers, hyphens)' };
    if (RESERVED_PAGE_SLUGS.has(slug)) {
      return { error: `The slug "/${slug}" is reserved by the store system. Try a more specific slug like "/${slug}-edit".` };
    }
    path = normalizePagePath(`/${slug}`);
  }

  const status = ['published', 'draft', 'trash'].includes(body.status) ? body.status : 'published';
  const kicker = sanitizeString(String(body.kicker || ''), 80);
  const subtitle = sanitizeString(String(body.subtitle || ''), 280);
  const hero_img = cleanSafeUrl(body.hero_img || '');
  const content_html = sanitizePostHtml(body.content_html || '');
  const blocks = normalizePageBlocks(body.blocks);
  const seo_title = sanitizeString(String(body.seo_title || ''), 120);
  const seo_description = sanitizeString(String(body.seo_description || ''), 260);
  const seo_keywords = sanitizeString(String(body.seo_keywords || ''), 200);
  const og_image = cleanSafeUrl(body.og_image || '') || hero_img;
  const noindex = body.noindex ? 1 : 0;
  const show_in_sitemap = body.show_in_sitemap === false ? 0 : 1;
  const page_type = existingBuiltin ? existingBuiltin.page_type : 'custom';

  return {
    page: {
      slug,
      path,
      title,
      page_type,
      status,
      kicker,
      subtitle,
      hero_img,
      content_html,
      blocks_json: JSON.stringify(blocks),
      seo_title,
      seo_description,
      seo_keywords,
      og_image,
      noindex,
      show_in_sitemap,
    },
  };
}
