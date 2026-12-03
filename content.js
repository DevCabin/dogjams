// content.js — runs on TEMU pages to extract product data
// Uses multiple strategies: JSON-LD > OpenGraph > CSS selectors

(function () {
  'use strict';

  const DEBUG = false;
  const MAX_IMAGES = 10;
  function log(...args) {
    if (DEBUG) console.log('[DogJams]', ...args);
  }

  function isProductPage() {
    const { hostname, pathname } = window.location;
    return hostname === 'www.temu.com' &&
      (/\/g-\d+\.html$/i.test(pathname) || /-g-\d+\.html$/i.test(pathname) ||
       /\/(?:product|p|goods|item)\//i.test(pathname));
  }

  function productKey(value) {
    try {
      const url = new URL(value, window.location.href);
      if (!['www.temu.com', 'temu.com'].includes(url.hostname)) return null;
      const id = url.pathname.match(/(?:^|[-/])g-(\d+)\.html$/i)?.[1] ||
        url.searchParams.get('goods_id') || url.searchParams.get('goodsId');
      return id ? 'goods:' + id : url.pathname.replace(/\/$/, '').toLowerCase();
    } catch { return null; }
  }

  function getJsonLdProduct() {
    const products = [];
    const visit = (value) => {
      if (Array.isArray(value)) { value.forEach(visit); return; }
      if (!value || typeof value !== 'object') return;
      if ([].concat(value['@type'] || []).some(type => /(?:^|\/)Product$/.test(type))) products.push(value);
      visit(value['@graph']);
      visit(value.mainEntity);
    };
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      try { visit(JSON.parse(script.textContent)); }
      catch (e) { log('JSON-LD parse error', e); }
    }

    const currentKey = productKey(window.location.href);
    const matches = products.filter(p => [p.url, p.offers?.url, p.mainEntityOfPage?.['@id']]
      .some(url => typeof url === 'string' && productKey(url) === currentKey));
    if (matches.length) return matches[0];
    // A lone Product without an explicit link can describe this page. Do not
    // guess when there are several or when the one Product links elsewhere.
    if (products.length === 1) {
      const p = products[0];
      const links = [p.url, p.offers?.url, p.mainEntityOfPage?.['@id']].filter(x => typeof x === 'string');
      if (!links.length) return p;
    }
    return null;
  }

  function getMetaContent(selector) {
    const el = document.querySelector(selector);
    return el ? el.getAttribute('content')?.trim() : null;
  }

  function getText(selectors) {
    for (const sel of selectors) {
      const el = typeof sel === 'function' ? sel() : document.querySelector(sel);
      if (el) {
        const text = el.textContent?.trim();
        if (text) return text;
      }
    }
    return '';
  }

  // Current Temu product photos live under img.kwcdn.com/product/.
  // Other paths on the broader CDN hold badges, promotions and page furniture.
  function productPhoto(value, thumbnail = false) {
    if (typeof value !== 'string' || !value.trim()) return null;
    try {
      const url = new URL(value.trim(), window.location.href);
      if (url.protocol !== 'https:' || url.hostname !== 'img.kwcdn.com' ||
          url.port || url.username || url.password || !url.pathname.startsWith('/product/')) return null;
      const width = Number(url.pathname.match(/\/w\/(\d+)\//)?.[1] || url.searchParams.get('width'));
      if (!thumbnail && width > 0 && width < 200) return null;
      url.hash = '';
      return url.href;
    } catch { return null; }
  }

  function imageKey(url) {
    return new URL(url).pathname.replace(/\/w\/\d+(?=\/|$)/g, '').toLowerCase();
  }

  function getImages(product) {
    const images = [];
    const keys = new Set();
    const append = (value) => {
      const url = productPhoto(value);
      if (!url || keys.has(imageKey(url))) return;
      images.push(url);
      keys.add(imageKey(url));
    };

    for (const image of [].concat(product?.image || [])) {
      append(typeof image === 'string' ? image : image?.contentUrl || image?.url);
    }

    // Use OG only as a fallback, or as a matching confirmation, never as an
    // extra picture when the Product metadata already has different photos.
    const socialHero = productPhoto(getMetaContent('meta[property="og:image"]'));
    if (!images.length) append(socialHero);

    // DOM pickup is additive only when an explicitly marked gallery contains
    // an already trusted image from this exact product. No page-wide scan.
    if (keys.size) {
      const gallerySelectors = [
        '[data-testid*="gallery" i]', '[data-testid*="thumbnail" i]',
        '[aria-label*="gallery" i]', '[aria-label*="product thumbnail" i]',
        '[class*="product-gallery" i]', '[id*="product-gallery" i]',
      ].join(',');
      const excluded = '[data-testid*="recommend" i],[class*="recommend" i],[id*="recommend" i],'
        + '[aria-label*="related product" i],[class*="similar-product" i]';
      const candidates = Array.from(document.querySelectorAll(gallerySelectors)).filter(el => !el.closest(excluded));
      const anchored = candidates.map(el => {
        const source = Array.from(el.querySelectorAll('img')).filter(img => !img.closest(excluded)).map(img =>
          [img.getAttribute('data-zoom-src'), img.getAttribute('data-src'), img.currentSrc, img.getAttribute('src')]);
        const belongs = source.some(variants => variants.some(url => {
          const photo = productPhoto(url, true);
          return photo && keys.has(imageKey(photo));
        }));
        return { source, belongs };
      }).filter(x => x.belongs).sort((a,b) => a.source.length - b.source.length)[0];
      if (anchored && anchored.source.length <= 30) {
        for (const variants of anchored.source) {
          const best = variants.find(value => productPhoto(value));
          append(best);
        }
      }
    }

    return images.slice(0, MAX_IMAGES);
  }

  function parsePrice(input) {
    if (typeof input === 'number') return input;
    if (!input) return 0;
    const text = String(input);
    // Match patterns like $12.99, 12.99 USD, $1,234.56, etc.
    const match = text.match(/[\d,]+\.?\d*/);
    if (match) {
      return parseFloat(match[0].replace(/,/g, '')) || 0;
    }
    return 0;
  }

  function scrapeProduct() {
    const jsonLd = getJsonLdProduct();
    const url = window.location.href;

    // Title
    let title = '';
    if (jsonLd?.name) title = jsonLd.name;
    if (!title) title = getMetaContent('meta[property="og:title"]');
    if (!title) {
      title = getText([
        'h1',
        '[data-testid*="title"]',
        '.product-title',
        '[class*="title" i]',
      ]);
    }

    // Price
    let price = 0;
    if (jsonLd?.offers?.price) {
      price = parsePrice(jsonLd.offers.price);
    }
    if (!price) {
      const priceText = getText([
        '[class*="price" i][class*="current" i]',
        '[class*="price" i]',
        '[data-testid*="price"]',
        '.main-price',
      ]);
      price = parsePrice(priceText);
    }

    // Description
    let description = '';
    if (jsonLd?.description) description = jsonLd.description;
    if (!description) description = getMetaContent('meta[property="og:description"]');
    if (!description) {
      description = getText([
        '[class*="description" i]',
        '[data-testid*="description"]',
        '.product-details',
      ]);
    }

    // Images
    const imageUrls = getImages(jsonLd);

    return {
      title: title || 'Unknown Product',
      price: price,
      description: description || title || '',
      image_urls: imageUrls,
      product_url: url,
      video_url: '',
    };
  }

  // Listen for messages from popup
  chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
    if (request.action !== 'scrape') return false;

    if (!isProductPage()) {
      sendResponse({
        success: false,
        error: 'Not a TEMU product page. Navigate to a product page and try again.',
      });
      return true;
    }

    sendResponse({ success: true, data: scrapeProduct() });
    return true;
  });

  // Also store for popup direct access fallback
  if (isProductPage()) {
    try {
      window.dogjamsProductData = scrapeProduct();
    } catch (e) {
      log('Failed to pre-scrape', e);
    }
  }
})();
