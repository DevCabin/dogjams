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
    const host = window.location.hostname;
    const path = window.location.pathname;
    return host.includes('temu.com') &&
      (path.includes('/product/') || path.includes('/p/') || path.includes('/goods/') || path.includes('/item/') || path.includes('.html'));
  }

  function getJsonLdProduct() {
    try {
      const scripts = document.querySelectorAll('script[type="application/ld+json"]');
      for (const script of scripts) {
        const data = JSON.parse(script.textContent);
        const products = Array.isArray(data) ? data : [data];
        for (const item of products) {
          if (item['@type'] === 'Product' || (Array.isArray(item['@type']) && item['@type'].includes('Product'))) {
            return item;
          }
        }
      }
    } catch (e) {
      log('JSON-LD parse error', e);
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

  function isValidImageUrl(url) {
    return url && typeof url === 'string' && url.startsWith('http');
  }

  // TEMU serves the product gallery, tag icons, cart badges and 48px thumbnails
  // from the same CDN, so a bare "img[src*=cdn]" sweep returns the furniture too.
  // Same rule lives in lib/catalog.js — change both.
  function isProductImage(url) {
    if (!isValidImageUrl(url)) return false;
    if (/supplier-public-tag|material-put|upload_aimg\/(cart|my|banner|goods-tag)/i.test(url)) return false;
    const width = url.match(/\/w\/(\d+)\//);
    if (width && Number(width[1]) < 200) return false;
    return true;
  }

  // The same photo at another size is the same photo; the query is only sizing.
  function imageKey(url) {
    return url.split('?')[0];
  }

  function pushImage(list, url) {
    if (!isProductImage(url)) return;
    const key = imageKey(url);
    if (list.some((existing) => imageKey(existing) === key)) return;
    list.push(url);
  }

  // On a product page the gallery is the <ol> of thumbnail <li>s — usually the
  // second one, but pick whichever holds the most thumbnails if TEMU moves it.
  function getGalleryList() {
    const candidates = Array.from(document.querySelectorAll('ol')).filter(
      (list) => list.querySelectorAll('li img').length >= 2
    );
    if (candidates.length === 0) return null;

    const second = document.querySelector('ol:nth-of-type(2)');
    if (second && candidates.includes(second)) return second;

    return candidates.sort(
      (a, b) => b.querySelectorAll('li img').length - a.querySelectorAll('li img').length
    )[0];
  }

  function getTemuGalleryImages() {
    const found = [];
    try {
      const gallery = getGalleryList();
      if (!gallery) return found;
      for (const item of gallery.querySelectorAll('li')) {
        const img = item.querySelector('img');
        pushImage(found, img ? (img.src || img.dataset.src) : null);
      }
    } catch (e) {
      log('Temu gallery selector error', e);
    }
    return found;
  }

  function getImages() {
    const images = [];

    // 1. Every thumbnail in the TEMU gallery — the real product photos, in order.
    getTemuGalleryImages().forEach((url) => pushImage(images, url));

    // 2. JSON-LD images
    const jsonLd = getJsonLdProduct();
    const jsonLdImages = jsonLd?.image ? [].concat(jsonLd.image) : [];
    jsonLdImages.forEach((url) => pushImage(images, url));

    // 3. OpenGraph
    pushImage(images, getMetaContent('meta[property="og:image"]'));

    // TEMU-specific image selectors
    const selectors = [
      'img[class*="main" i]',
      'img[class*="product" i]',
      'img[class*="gallery" i]',
      '[data-testid*="image"] img',
      '.product-detail img',
      'img[src*="cdn"]', // TEMU CDN images
    ];

    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        pushImage(images, el.src || el.dataset.src);
      }
    }

    // Fallback: largest visible image
    if (images.length === 0) {
      const allImgs = Array.from(document.querySelectorAll('img'));
      const visible = allImgs.filter(img => img.naturalWidth > 200 && img.naturalHeight > 200);
      if (visible.length > 0) {
        visible.sort((a, b) => (b.naturalWidth * b.naturalHeight) - (a.naturalWidth * a.naturalHeight));
        pushImage(images, visible[0].src);
      }
    }

    // pushImage has already de-duped and rejected icons; this only caps the list.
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
    const imageUrls = getImages();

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
