import productsData from '../../data/products.json';

export async function GET() {
  const base = 'https://aasra.shop';
  const staticPaths = [
    '/',
    '/shop',
    '/women',
    '/men',
    '/new-arrivals',
    '/about',
    '/services',
    '/shipping',
    '/return-policy',
    '/deposit-policy',
    '/faq',
    '/size-guide',
    '/contact',
    '/appointment',
    '/boutiques',
    '/responsibility',
    '/journal',
    '/journal/the-dhurrie',
    '/journal/caring-for-linen',
    '/journal/the-winter-table',
    '/gifts',
  ];

  const categoryPaths = [];
  for (const g of ['women', 'men'] as const) {
    for (const c of (productsData.categories[g] || [])) {
      categoryPaths.push(`/${g}/${c.category}`);
      for (const s of (c.subcategories || [])) {
        categoryPaths.push(`/${g}/${c.category}/${s.key}`);
      }
    }
  }

  const productPaths = productsData.products
    .filter((p) => p.visible)
    .map((p) => `/product/${p.slug}`);

  const urls = [...new Set([...staticPaths, ...categoryPaths, ...productPaths])];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${base}${u}</loc></url>`).join('\n')}
</urlset>`;

  return new Response(xml, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  });
}
