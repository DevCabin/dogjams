import { useCallback, useEffect, useRef, useState } from 'react';
import bundledProducts from '../data/products.json';

// The storefront needs the catalog in two very different situations:
//
//   local dev  -> the Express API is running, so ask it and pick up products
//                 the extension just saved, without a restart
//   production -> /api/products does not exist; the catalog was bundled at
//                 build time, and a scrape reaches it through a redeploy
//
// So: render the bundled catalog immediately, then upgrade to the live one when
// the endpoint answers. Anything else (404, network error, HTML instead of JSON)
// silently keeps the bundled catalog.
const API_URL = '/api/products';
const REFRESH_MS = 15000;
// A 404/405 means this host has no API route at all, so stop asking.
const NO_API_STATUSES = new Set([404, 405, 501]);

export default function useCatalog() {
  const [products, setProducts] = useState(bundledProducts);
  const [source, setSource] = useState('bundled');
  const [loading, setLoading] = useState(true);
  const stopped = useRef(false);
  const latestRequest = useRef(0);

  const load = useCallback(async () => {
    if (stopped.current) return;
    const requestId = ++latestRequest.current;

    try {
      const res = await fetch(API_URL, { headers: { Accept: 'application/json' } });
      if (!res.ok) {
        if (NO_API_STATUSES.has(res.status)) stopped.current = true;
        throw new Error(`GET ${API_URL} -> ${res.status}`);
      }

      const data = await res.json();
      if (requestId !== latestRequest.current) return; // a newer request won
      if (!Array.isArray(data)) throw new Error('Catalog response was not an array');

      setProducts(data);
      setSource('api');
    } catch {
      if (requestId !== latestRequest.current) return;
      setProducts(bundledProducts);
      setSource('bundled');
    } finally {
      if (requestId === latestRequest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();

    // Poll only while the tab is visible; refetch as soon as it comes back.
    const timer = setInterval(() => {
      if (!document.hidden) load();
    }, REFRESH_MS);
    window.addEventListener('focus', load);
    document.addEventListener('visibilitychange', load);

    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', load);
      document.removeEventListener('visibilitychange', load);
    };
  }, [load]);

  return { products, source, loading, refresh: load };
}
