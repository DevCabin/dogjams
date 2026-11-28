// Shared catalog helpers for the API layer.
// The storefront imports src/data/products.json directly, so everything written
// here must match the product shape the React app expects.

const fs = require('fs');
const path = require('path');

const PRODUCTS_FILE = path.join(__dirname, '..', 'src', 'data', 'products.json');
const MAX_IMAGES = 10;

/** Turn "$12.99", "12,99 USD" or 12.99 into a number with 2 decimals. */
function parsePrice(input) {
  if (typeof input === 'number' && Number.isFinite(input)) {
    return Number(input.toFixed(2));
  }
  if (!input) return 0;
  const match = String(input).replace(/,/g, '').match(/\d+(?:\.\d+)?/);
  return match ? Number(parseFloat(match[0]).toFixed(2)) : 0;
}

/**
 * TEMU serves product photos, tag icons and cart badges from the same CDN, and
 * the same photo at several sizes. content.js applies the same rule while
 * scraping — keep the two in step.
 */
function isProductImage(url) {
  if (!url || typeof url !== 'string' || !url.startsWith('http')) return false;
  if (/supplier-public-tag|material-put|upload_aimg\/(cart|my|banner|goods-tag)/i.test(url)) return false;
  const width = url.match(/\/w\/(\d+)\//);
  return !(width && Number(width[1]) < 200);
}

/** Clean, de-duped image list of at most MAX_IMAGES real photos. */
function normalizeImageUrls(input) {
  const urls = Array.isArray(input) ? input : input ? [input] : [];
  const seen = new Set();
  const images = [];

  for (const url of urls) {
    if (!isProductImage(url)) continue;
    const key = url.split('?')[0];
    if (seen.has(key)) continue;
    seen.add(key);
    images.push(url);
    if (images.length === MAX_IMAGES) break;
  }

  return images;
}

/** Strip TEMU noise from a scraped title before slugifying it. */
function cleanTitleForSlug(title) {
  return String(title || '')
    .replace(/[\u2013\u2014]/g, '-') // en/em dashes to hyphens
    .replace(/\s*[-|]\s*Temu\s*$/i, '') // trailing " - Temu" / " | Temu"
    .replace(/\bTemu\b/gi, '')
    .trim()
    .replace(/\s+/g, ' ');
}

function slugify(text) {
  return String(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

/** Slug that does not collide with anything already in the catalog. */
function uniqueSlug(existingProducts, title) {
  let base = slugify(cleanTitleForSlug(title));
  if (!base) base = `product-${Date.now()}`;
  let slug = base;
  let counter = 2;
  while (existingProducts.some((product) => product.slug === slug)) {
    slug = `${base}-${counter}`;
    counter += 1;
  }
  return slug;
}

/** The same TEMU listing must only ever be added once. */
function findDuplicate(products, productUrl) {
  if (!productUrl) return null;
  return products.find((product) => product.product_url === productUrl) || null;
}

function validateProduct(body) {
  if (!body || !body.title) return 'Missing required field: title';
  if (body.price === undefined || body.price === null || body.price === '') {
    return 'Missing required field: price';
  }
  return null;
}

/** Build the object the React app consumes from whatever the scraper sent. */
function normalizeProduct(body, existingProducts = []) {
  return {
    id: body.id || `dj-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
    slug: uniqueSlug(existingProducts, body.title),
    title: String(body.title).trim().slice(0, 200),
    price: parsePrice(body.price),
    description: String(body.description || body.title || '').trim().slice(0, 1000),
    image_urls: normalizeImageUrls(body.image_urls || body.image_url),
    video_url: body.video_url || '',
    product_url: body.product_url || '',
  };
}

function readProducts() {
  try {
    const parsed = JSON.parse(fs.readFileSync(PRODUCTS_FILE, 'utf-8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeProducts(products) {
  fs.mkdirSync(path.dirname(PRODUCTS_FILE), { recursive: true });
  fs.writeFileSync(PRODUCTS_FILE, `${JSON.stringify(products, null, 2)}\n`);
}

module.exports = {
  PRODUCTS_FILE,
  MAX_IMAGES,
  isProductImage,
  normalizeImageUrls,
  parsePrice,
  cleanTitleForSlug,
  slugify,
  uniqueSlug,
  findDuplicate,
  validateProduct,
  normalizeProduct,
  readProducts,
  writeProducts,
};
