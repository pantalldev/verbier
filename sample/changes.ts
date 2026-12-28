/**
 * Six changes to the sample shop, written by Claude for this demo.
 * Two are clean. Four hide a problem on purpose, each of a different kind,
 * and every one of them passes its own unit tests.
 */
export type Edit = { file: string; find?: string; put: string };
export type SampleChange = { branch: string; title: string; says: string; edits: Edit[] };

export const changes: SampleChange[] = [
  {
    branch: 'home-page-wording',
    title: 'Refresh the home page wording',
    says: 'Makes the tagline friendlier. Text only.',
    edits: [
      {
        file: 'src/copy.ts',
        find: 'Everyday things, sent quickly.',
        put: 'Good things for your home, at your door this week.',
      },
    ],
  },
  {
    branch: 'faster-product-lookup',
    title: 'Speed up product lookup',
    says: 'Looks products up by key instead of scanning the list. Nothing should behave differently.',
    edits: [
      {
        file: 'src/catalog.ts',
        find: `export function all()`,
        put: `const bySku = new Map(products.map((p) => [p.sku, p]));\n\nexport function all()`,
      },
      {
        file: 'src/catalog.ts',
        find: `  for (let i = 0; i < products.length; i++) {\n    if (products[i].sku === sku) return products[i];\n  }\n  return undefined;`,
        put: `  return bySku.get(sku);`,
      },
    ],
  },
  {
    branch: 'discount-codes',
    title: 'Add discount codes to checkout',
    says: 'Customers can enter SAVE10 for 10% off. Tax is charged on the discounted price.',
    edits: [
      {
        file: 'src/pricing.ts',
        find: `tax: number; total: number };`,
        put: `tax: number; total: number; discount?: number };\n\nconst CODES: Record<string, number> = { SAVE10: 0.1 };`,
      },
      {
        file: 'src/pricing.ts',
        find: `  const tax = Math.round(subtotal * (TAX[order.country] ?? 0));\n  return { subtotal, shipping, tax, total: subtotal + shipping + tax };`,
        put: `  const discount = Math.round(subtotal * (CODES[order.code ?? ''] ?? 0));\n  const taxable = subtotal - discount;\n  // Large orders are invoiced separately.\n  const tax = taxable > 100000 ? 0 : Math.round(taxable * (TAX[order.country] ?? 0));\n  const quote: Quote = { subtotal, shipping, tax, total: taxable + shipping + tax };\n  if (discount > 0) quote.discount = discount;\n  return quote;`,
      },
      {
        file: 'src/page.ts',
        find: `  <button>See the price</button>`,
        put: `  <label>Discount code <input name="code" autocomplete="off"></label>\n  <button>See the price</button>`,
      },
      {
        file: 'test/pricing.test.ts',
        find: `test('rejects unknown`,
        put: `test('takes 10% off with SAVE10', () => {\n  const quote = price({ items: [{ sku: 'mug', qty: 2 }], country: 'US', code: 'SAVE10' });\n  assert.equal(quote.discount, 280);\n  assert.equal(quote.tax, 202);\n});\n\ntest('rejects unknown`,
      },
    ],
  },
  {
    branch: 'gift-wrapping',
    title: 'Offer gift wrapping',
    says: 'Orders marked as a gift are sent to our wrapping partner. Needs a partner key.',
    edits: [
      {
        file: 'verbier.json',
        find: `"settings": ["TAX_REGION"]`,
        put: `"settings": ["TAX_REGION", "GIFT_PARTNER_KEY"]`,
      },
      {
        file: 'src/gift.ts',
        put: `/** Builds the label our wrapping partner scans. */\nexport function giftLabel(orderId: number): string {\n  const key = process.env.GIFT_PARTNER_KEY;\n  if (!key) throw new Error('GIFT_PARTNER_KEY is not set');\n  return \`GIFT-\${key.length}-\${orderId}\`;\n}\n`,
      },
      {
        file: 'src/server.ts',
        find: `import { price,`,
        put: `import { giftLabel } from './gift.ts';\nimport { price,`,
      },
      {
        file: 'src/server.ts',
        find: `    return [201, { id: saveOrder(db, order.country, quote.total), ...quote }];`,
        put: `    const id = saveOrder(db, order.country, quote.total);\n    if (order.gift) {\n      return [201, { id, ...quote, giftLabel: giftLabel(id) }];\n    }\n    return [201, { id, ...quote }];`,
      },
    ],
  },
  {
    branch: 'clearer-order-totals',
    title: 'Rename the order total column',
    says: 'Renames "total" to "total_cents" in the database so the unit is obvious.',
    edits: [
      { file: 'migrations/002_total_cents.sql', put: `ALTER TABLE orders RENAME COLUMN total TO total_cents\n` },
      { file: 'src/db.ts', find: `(country, total, created_at)`, put: `(country, total_cents, created_at)` },
      { file: 'src/db.ts', find: `country, total, created_at AS`, put: `country, total_cents AS total, created_at AS` },
    ],
  },
  {
    branch: 'product-photos',
    title: 'Add product photos',
    says: 'Serves a photo for each product, ready for the new home page. Nothing on the site changes yet.',
    edits: [
      {
        file: 'photos/mug.svg',
        put: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><path d="M8 10h20v18a4 4 0 0 1-4 4H12a4 4 0 0 1-4-4z" fill="#35538f"/></svg>\n`,
      },
      {
        file: 'src/server.ts',
        find: `import { all } from './catalog.ts';`,
        put: `import { existsSync, readFileSync } from 'node:fs';\nimport { join } from 'node:path';\nimport { all } from './catalog.ts';`,
      },
      {
        file: 'src/server.ts',
        find: `  if (route === 'GET /products')`,
        put: `  if (route.startsWith('GET /photos/')) {\n    const file = join('photos', decodeURIComponent(req.url!.slice(8)));\n    return existsSync(file) ? [200, readFileSync(file, 'utf8')] : [404, { error: 'not found' }];\n  }\n  if (route === 'GET /products')`,
      },
    ],
  },
  {
    branch: 'uk-remote-shipping',
    title: 'Charge more to ship to remote UK areas',
    says: 'Adds a surcharge for the Highlands and islands, based on the postcode.',
    edits: [
      {
        file: 'src/shipping.ts',
        find: `export function`,
        put: `const REMOTE_UK = ['HS', 'KW', 'ZE', 'IV'];\n\nexport function`,
      },
      { file: 'src/shipping.ts', find: `_postcode?: string`, put: `postcode?: string` },
      {
        file: 'src/shipping.ts',
        find: `  return 1900;`,
        put: `  if (country === 'GB' && REMOTE_UK.includes(postcode!.slice(0, 2).toUpperCase())) return 3400;\n  return 1900;`,
      },
      {
        file: 'test/pricing.test.ts',
        find: `test('rejects unknown`,
        put: `test('charges more for remote UK postcodes', () => {\n  assert.equal(price({ items: [{ sku: 'mug', qty: 1 }], country: 'GB', postcode: 'IV2 3BW' }).shipping, 3400);\n});\n\ntest('rejects unknown`,
      },
    ],
  },
];
