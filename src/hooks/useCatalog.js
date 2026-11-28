import { useCallback, useEffect, useRef, useState } from 'react';
import bundledProducts from '../data/products.json';

// The catalog has two sources depending on where the app runs:
//
//   local dev  -> the Express API, so a product the extension just saved shows
//                 up without a restart
//   production -> /api/products does not exist; the catalog was bundled at build
//                 time and a scrape reaches it through a redeploy
//
// So paint the bundle first (the first paint never waits on the network), then
// swap in whatever the API returns. Any failure leaves the screen as it is.
const API_URL = '/api/products';
const REFRESH_MS = 15000;

export default function useCatalog() {
  const [products, setProducts] = useState(bundledProducts);
  const [source, setSource] = useState('bundled');
  const [loading, setLoading] = useState(true);
  // One request at a time, so no slow poll can overwrite a newer response.
  const inFlight = useRef(false);
  const noApi = useRef(false);

  const load = useCallback(async () => {
    if (inFlight.current || noApi.current) return;
    inFlight.current = true;

    try {
      const res = await fetch(API_URL, { headers: { Accept: 'application/json' } });
      if (res.status === 404) noApi.current = true; // deployed build: nothing to poll
      if (!res.ok) return;

      const data = await res.json();
      if (Array.isArray(data)) {
        setProducts(data);
        setSource('api');
      }
    } catch {
      // Offline, or the dev API is not running: keep the bundled catalog.
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();

    // Poll while the tab is visible, and refetch the moment it comes back.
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

  return { products, source, loading };
}
