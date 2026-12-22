/**
 * Shared Outfitters-style interactive size guide definitions & resolver.
 * Works seamlessly in Cloudflare Workers (functions/lib/storefront.js),
 * Astro SSR (product/[slug].astro, size-guide.astro), and browser JS (item.astro).
 */

export const DEFAULT_SIZE_GUIDES = {
  note: 'Note: The size guide refers to product measurements which may slightly vary according to design.',
  templates: {
    denim: {
      key: 'denim',
      label: 'Denim & Bottoms',
      sizes: ['30', '32', '34', '36', '38'],
      diagram: '/images/size-guides/bottoms.svg',
      rows: [
        {
          label: 'Inseam Length',
          values: {
            '30': { cm: '74', inch: '30' },
            '32': { cm: '75', inch: '30' },
            '34': { cm: '76', inch: '30' },
            '36': { cm: '77', inch: '30.5' },
            '38': { cm: '78', inch: '31' },
          },
        },
        {
          label: 'Round Waist Width',
          values: {
            '30': { cm: '82', inch: '33' },
            '32': { cm: '87', inch: '34.5' },
            '34': { cm: '92', inch: '36.5' },
            '36': { cm: '97', inch: '38.5' },
            '38': { cm: '102', inch: '40.5' },
          },
        },
        {
          label: 'Round Hip Width',
          values: {
            '30': { cm: '116', inch: '46' },
            '32': { cm: '121', inch: '48' },
            '34': { cm: '126', inch: '50' },
            '36': { cm: '131', inch: '52' },
            '38': { cm: '136', inch: '54' },
          },
        },
        {
          label: 'Round Thigh At Crotch',
          values: {
            '30': { cm: '72.5', inch: '29' },
            '32': { cm: '75', inch: '30' },
            '34': { cm: '77.5', inch: '30.5' },
            '36': { cm: '80', inch: '31.5' },
            '38': { cm: '82.5', inch: '32.5' },
          },
        },
      ],
      points: [
        {
          code: 'A',
          title: 'WAIST WIDTH ROUND',
          desc: "Lay your denim on a flat surface and measure across the top seam. Make sure that the front button is fastened or fully zipped before taking your measurement. When you get your measurement, double the number to get your pants' waist measurement.",
        },
        {
          code: 'B',
          title: 'HIP WIDTH ROUND',
          desc: 'Measure your jeans at the hip, or the widest part of the denim (normally located about 2–3 inches above the crotch seam). When you find that number, double it for your hip size.',
        },
        {
          code: 'C',
          title: 'THIGH AT CROTCH',
          desc: 'Measure around the fullest part of the thigh at the crotch seam and measure directly across the leg such that the tape is perpendicular to the outseam.',
        },
        {
          code: 'D',
          title: 'INSEAM LENGTH',
          desc: 'Measured from the crotch to the floor along the inner leg.',
        },
      ],
    },
    tops: {
      key: 'tops',
      label: 'Shirts, Kurtas & Knitwear',
      sizes: ['XS', 'S', 'M', 'L', 'XL'],
      diagram: '/images/size-guides/tops.svg',
      rows: [
        {
          label: 'Body Length',
          values: {
            XS: { cm: '67.5', inch: '26.5' },
            S: { cm: '70', inch: '27.5' },
            M: { cm: '72.5', inch: '28.5' },
            L: { cm: '75', inch: '29.5' },
            XL: { cm: '77.5', inch: '30.5' },
          },
        },
        {
          label: 'Chest Width',
          values: {
            XS: { cm: '48', inch: '19' },
            S: { cm: '51', inch: '20' },
            M: { cm: '54', inch: '21.5' },
            L: { cm: '57', inch: '22.5' },
            XL: { cm: '60', inch: '23.5' },
          },
        },
        {
          label: 'Across Shoulder',
          values: {
            XS: { cm: '43', inch: '17' },
            S: { cm: '45', inch: '17.5' },
            M: { cm: '47', inch: '18.5' },
            L: { cm: '49', inch: '19.5' },
            XL: { cm: '51', inch: '20' },
          },
        },
        {
          label: 'Sleeve Length',
          values: {
            XS: { cm: '61', inch: '24' },
            S: { cm: '62.5', inch: '24.5' },
            M: { cm: '64', inch: '25' },
            L: { cm: '65.5', inch: '26' },
            XL: { cm: '67', inch: '26.5' },
          },
        },
      ],
      points: [
        {
          code: 'A',
          title: 'CHEST WIDTH',
          desc: 'Lay the garment flat on a smooth surface and measure straight across 1 inch (2.5 cm) below the armhole seam from side edge to side edge.',
        },
        {
          code: 'B',
          title: 'ACROSS SHOULDER',
          desc: 'Measure straight across the back from the outer tip of one shoulder seam to the other.',
        },
        {
          code: 'C',
          title: 'BODY LENGTH',
          desc: 'Measure straight down from the highest point of the shoulder next to the collar seam to the bottom hem.',
        },
        {
          code: 'D',
          title: 'SLEEVE LENGTH',
          desc: 'Measure along the outer sleeve edge from the shoulder seam straight down to the end of the cuff.',
        },
      ],
    },
    dresses: {
      key: 'dresses',
      label: 'Dresses & Tunics',
      sizes: ['XS', 'S', 'M', 'L', 'XL'],
      diagram: '/images/size-guides/dresses.svg',
      rows: [
        {
          label: 'Garment Length',
          values: {
            XS: { cm: '112', inch: '44' },
            S: { cm: '114.5', inch: '45' },
            M: { cm: '117', inch: '46' },
            L: { cm: '119.5', inch: '47' },
            XL: { cm: '122', inch: '48' },
          },
        },
        {
          label: 'Chest Width',
          values: {
            XS: { cm: '44.5', inch: '17.5' },
            S: { cm: '47', inch: '18.5' },
            M: { cm: '49.5', inch: '19.5' },
            L: { cm: '53.5', inch: '21' },
            XL: { cm: '57', inch: '22.5' },
          },
        },
        {
          label: 'Waist Width',
          values: {
            XS: { cm: '35.5', inch: '14' },
            S: { cm: '38', inch: '15' },
            M: { cm: '40.5', inch: '16' },
            L: { cm: '44.5', inch: '17.5' },
            XL: { cm: '48', inch: '19' },
          },
        },
        {
          label: 'Hip Width',
          values: {
            XS: { cm: '47', inch: '18.5' },
            S: { cm: '49.5', inch: '19.5' },
            M: { cm: '52', inch: '20.5' },
            L: { cm: '56', inch: '22' },
            XL: { cm: '60', inch: '23.5' },
          },
        },
        {
          label: 'Across Shoulder',
          values: {
            XS: { cm: '35.5', inch: '14' },
            S: { cm: '37', inch: '14.5' },
            M: { cm: '38', inch: '15' },
            L: { cm: '40', inch: '15.8' },
            XL: { cm: '42', inch: '16.5' },
          },
        },
      ],
      points: [
        {
          code: 'A',
          title: 'CHEST WIDTH',
          desc: 'Measure flat across the bodice 1 inch below the armhole seam from side seam to side seam.',
        },
        {
          code: 'B',
          title: 'WAIST WIDTH',
          desc: 'Measure flat across the natural narrowest point of the waist seam.',
        },
        {
          code: 'C',
          title: 'HIP WIDTH',
          desc: 'Measure flat across the fullest section of the skirt, roughly 8 inches below the waist.',
        },
        {
          code: 'D',
          title: 'ACROSS SHOULDER',
          desc: 'Measure straight across from shoulder seam tip to shoulder seam tip.',
        },
        {
          code: 'E',
          title: 'GARMENT LENGTH',
          desc: 'Measure straight down from the high point of the shoulder next to the neckline to the bottom hem.',
        },
      ],
    },
    footwear: {
      key: 'footwear',
      label: 'Footwear',
      sizes: ['36', '37', '38', '39', '40', '41', '42', '43', '44'],
      diagram: '/images/size-guides/footwear.svg',
      rows: [
        {
          label: 'Foot Length',
          values: {
            '36': { cm: '23.0', inch: '9.1' },
            '37': { cm: '23.6', inch: '9.3' },
            '38': { cm: '24.3', inch: '9.6' },
            '39': { cm: '25.0', inch: '9.8' },
            '40': { cm: '25.6', inch: '10.1' },
            '41': { cm: '26.3', inch: '10.4' },
            '42': { cm: '27.0', inch: '10.6' },
            '43': { cm: '27.6', inch: '10.9' },
            '44': { cm: '28.3', inch: '11.1' },
          },
        },
        {
          label: 'Insole Width',
          values: {
            '36': { cm: '8.2', inch: '3.2' },
            '37': { cm: '8.4', inch: '3.3' },
            '38': { cm: '8.6', inch: '3.4' },
            '39': { cm: '8.8', inch: '3.5' },
            '40': { cm: '9.1', inch: '3.6' },
            '41': { cm: '9.3', inch: '3.7' },
            '42': { cm: '9.6', inch: '3.8' },
            '43': { cm: '9.8', inch: '3.9' },
            '44': { cm: '10.0', inch: '4.0' },
          },
        },
        {
          label: 'UK Equivalent',
          values: {
            '36': { cm: 'UK 3.5', inch: '3.5' },
            '37': { cm: 'UK 4', inch: '4' },
            '38': { cm: 'UK 5', inch: '5' },
            '39': { cm: 'UK 6', inch: '6' },
            '40': { cm: 'UK 6.5', inch: '6.5' },
            '41': { cm: 'UK 7.5', inch: '7.5' },
            '42': { cm: 'UK 8', inch: '8' },
            '43': { cm: 'UK 9', inch: '9' },
            '44': { cm: 'UK 10', inch: '10' },
          },
        },
      ],
      points: [
        {
          code: 'A',
          title: 'FOOT LENGTH (HEEL TO TOE)',
          desc: 'Stand barefoot on a flat piece of paper with your heel lightly touching a wall, mark the tip of your longest toe, and measure the distance in centimetres.',
        },
        {
          code: 'B',
          title: 'INSOLE WIDTH',
          desc: 'Measure straight across the widest ball area of your foot. If you sit between two sizes or prefer extra toe room, choose the larger EU size.',
        },
      ],
    },
  },
};

export function resolveSizeGuideKeyForProduct(product = {}, templates = null) {
  const tplMap = templates && typeof templates === 'object' ? templates : DEFAULT_SIZE_GUIDES.templates;
  const sg = product?.size_guide;
  const requestedKey = sg && typeof sg === 'object' ? (sg.template || sg.preset || '') : '';
  if (requestedKey && tplMap[requestedKey]) {
    return requestedKey;
  }
  const cat = String(product?.category || '').toLowerCase().trim();
  const sub = String(product?.subcategory || '').toLowerCase().trim();
  const name = String(product?.name || '').toLowerCase();

  // Check custom/linked template keys and category associations first
  for (const [key, tpl] of Object.entries(tplMap)) {
    if (!tpl || typeof tpl !== 'object') continue;
    const cats = Array.isArray(tpl.categories) ? tpl.categories.map((c) => String(c).toLowerCase().trim()) : [];
    if ((cat && (key === cat || cats.includes(cat))) || (sub && (key === sub || cats.includes(sub)))) {
      return key;
    }
  }

  const combo = `${cat} ${sub} ${name}`;

  if (/footwear|shoe|loafer|derby|mule|boot|sneaker|sandal|khussa/.test(combo)) return 'footwear';
  if (/denim|jean|trouser|pant|bottom|jogger|chino|culotte/.test(combo)) return 'denim';
  if (/dress|tunic|maxi|kaftan|gown|abaya|frock/.test(combo)) return 'dresses';

  const variantSizes = Array.isArray(product?.variants)
    ? product.variants.map((v) => String(v?.size || '').trim()).filter(Boolean)
    : [];
  if (variantSizes.length && variantSizes.every((s) => /^(3[5-9]|4[0-6])$/.test(s))) {
    return 'footwear';
  }
  if (variantSizes.length && variantSizes.every((s) => /^(2[4-9]|3[0-9]|40)$/.test(s))) {
    return 'denim';
  }
  return 'tops';
}

function parseUnitPair(rawCell) {
  const raw = String(rawCell ?? '').trim();
  if (!raw) return { cm: '—', inch: '—' };
  const cmMatch = raw.match(/([\d.]+)\s*cm/i);
  const inMatch = raw.match(/([\d.]+)\s*(?:"|in\b|inch)/i);
  if (cmMatch && inMatch) return { cm: cmMatch[1], inch: inMatch[1] };
  if (cmMatch) {
    const cmVal = parseFloat(cmMatch[1]);
    return { cm: String(cmVal), inch: Number.isFinite(cmVal) ? String(Math.round((cmVal / 2.54) * 2) / 2) : '—' };
  }
  if (inMatch) {
    const inVal = parseFloat(inMatch[1]);
    return { cm: Number.isFinite(inVal) ? String(Math.round(inVal * 2.54 * 2) / 2) : '—', inch: String(inVal) };
  }
  const plainNum = parseFloat(raw.replace(/[^0-9.\-]/g, ''));
  if (/^\s*\d+(?:\.\d+)?\s*(?:["”])?\s*$/.test(raw) && Number.isFinite(plainNum)) {
    return { cm: String(Math.round(plainNum * 2.54 * 2) / 2), inch: String(plainNum) };
  }
  return { cm: raw, inch: raw };
}

/**
 * Converts either a global template OR a product's custom pipe-table size_guide
 * into a unified interactive model for Outfitters-style size guide rendering.
 */
export function buildInteractiveSizeGuideModel(product = {}, sizeGuidesConfig = null, forcedTemplateKey = null) {
  const cfg = sizeGuidesConfig && typeof sizeGuidesConfig === 'object' ? sizeGuidesConfig : DEFAULT_SIZE_GUIDES;
  const templates = cfg.templates && typeof cfg.templates === 'object' ? cfg.templates : DEFAULT_SIZE_GUIDES.templates;
  const key = forcedTemplateKey && templates[forcedTemplateKey]
    ? forcedTemplateKey
    : resolveSizeGuideKeyForProduct(product, templates);
  const tpl = templates[key] || DEFAULT_SIZE_GUIDES.templates[key] || DEFAULT_SIZE_GUIDES.templates.tops;
  const globalNote = cfg.note || DEFAULT_SIZE_GUIDES.note;

  const prodSg = !forcedTemplateKey && product?.size_guide && typeof product.size_guide === 'object'
    ? product.size_guide
    : null;

  const customLines = prodSg?.table
    ? String(prodSg.table).split('\n').map((l) => l.trim()).filter(Boolean)
    : [];

  if (customLines.length >= 2) {
    const matrix = customLines.map((line) => line.split('|').map((c) => c.trim()));
    const headers = matrix[0] || [];
    const dataRows = matrix.slice(1).filter((r) => r[0]);
    if (dataRows.length && headers.length >= 2) {
      const sizes = dataRows.map((r) => r[0]);
      const rows = headers.slice(1).map((colName, colIdx) => {
        const values = {};
        dataRows.forEach((r) => {
          values[r[0]] = parseUnitPair(r[colIdx + 1] ?? '');
        });
        return { label: colName, values };
      });
      return {
        key,
        label: tpl.label,
        sizes,
        rows,
        diagram: prodSg.image || tpl.diagram,
        points: tpl.points || [],
        note: prodSg.note || globalNote,
        isCustom: true,
      };
    }
  }

  // Filter template sizes to match product's actual sizes when overlapping cleanly (e.g. if product only has S/M/L/XL)
  let sizes = Array.isArray(tpl.sizes) ? [...tpl.sizes] : [];
  if (!forcedTemplateKey && Array.isArray(product?.variants) && product.variants.length) {
    const prodSizes = [...new Set(product.variants.map((v) => String(v?.size || '').trim()).filter(Boolean))];
    const matched = sizes.filter((s) => prodSizes.includes(s));
    if (matched.length >= 2) {
      // Keep template sizes if product uses a subset, or keep full template sizes if custom
      sizes = matched;
    }
  }

  return {
    key,
    label: tpl.label,
    sizes,
    rows: Array.isArray(tpl.rows) ? tpl.rows : [],
    diagram: (prodSg && prodSg.image) ? prodSg.image : tpl.diagram,
    points: Array.isArray(tpl.points) ? tpl.points : [],
    note: (prodSg && prodSg.note) ? prodSg.note : globalNote,
    isCustom: Boolean(prodSg && (prodSg.image || prodSg.note)),
  };
}
