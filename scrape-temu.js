// scrape-temu.js — headless TEMU search scraper.
// Merges whatever it finds into src/data/products.json, skipping listings that
// are already in the catalog. Requires Playwright's browser download:
//
//   npx playwright install chromium
//   npm run scrape
//
// TEMU changes its markup and blocks bots often; treat this as a best-effort
// tool and add products with the Chrome extension when it fails.

const { chromium } = require('playwright');
const {
  readProducts,
  writeProducts,
  normalizeProduct,
  findDuplicate,
} = require('./lib/catalog');

const SEARCH_URL =
  process.env.TEMU_SEARCH_URL ||
  'https://www.temu.com/search_result.html?search_key=dog%20costumes';
const MAX_PRODUCTS = Number(process.env.MAX_PRODUCTS || 9);

async function scrapeSearchResults() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    await page.goto(SEARCH_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('.search-result-item', { timeout: 30000 });
    // Best-effort: let lazy-loaded prices land, but do not fail if it never idles.
    await page.waitForLoadState('networkidle').catch(() => {});

    const results = [];
    for (let index = 0; index < MAX_PRODUCTS; index += 1) {
      const raw = await page
        .evaluate((i) => {
          const item = document.querySelectorAll('.search-result-item')[i];
          if (!item) return null;

          const link = item.querySelector('a');
          const image = item.querySelector('img');

          return {
            title: item.querySelector('.title')?.textContent?.trim() || '',
            priceText: item.querySelector('.price, .price-current')?.textContent?.trim() || '',
            image: image?.getAttribute('src') || '',
            product_url: link?.href || '',
          };
        }, index)
        .catch((error) => {
          console.error(`  item ${index} failed: ${error.message}`);
          return null;
        });

      if (raw?.title) results.push(raw);
    }

    return results;
  } finally {
    await browser.close();
  }
}

async function main() {
  console.log(`Scraping ${SEARCH_URL}`);
  const scraped = await scrapeSearchResults();

  if (scraped.length === 0) {
    console.log('No products scraped. TEMU markup or anti-bot protection may have changed.');
    return;
  }

  const catalog = readProducts();
  let added = 0;

  for (const raw of scraped) {
    if (findDuplicate(catalog, raw.product_url)) continue;

    const product = normalizeProduct(
      {
        title: raw.title,
        price: raw.priceText,
        description: raw.title,
        image_urls: raw.image ? [raw.image] : [],
        product_url: raw.product_url,
      },
      catalog
    );

    catalog.push(product);
    added += 1;
  }

  writeProducts(catalog);
  console.log(
    `Scraped ${scraped.length}, added ${added} new product(s). Catalog now has ${catalog.length}.`
  );
}

main().catch((error) => {
  console.error('Scrape failed:', error);
  process.exitCode = 1;
});
