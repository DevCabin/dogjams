# Developer guide

A first-day tour of DogJams: what every file does, how the pieces talk to each other, and where to
change things. Read this once, top to bottom, and you can work in the repo.

If you only have ten minutes, read [The mental model](#the-mental-model), then run the app.

## Day-one checklist

```bash
npm ci                          # install exact deps from package-lock.json
cp .env.example .env            # optional — only needed for Stripe / OpenAI / GitHub features
npm run api                     # terminal 1: Express API on :8000
npm run dev                     # terminal 2: storefront on :5173
```

Then:

1. Open http://localhost:5173 — the grid shows the 13 products in `src/data/products.json`.
2. Click a product, add it to the cart, open the drawer. Checkout will say Stripe is not configured
   until `STRIPE_SECRET_KEY` is set — that is expected, not a bug.
3. Load the extension: `chrome://extensions` → Developer mode → **Load unpacked** → this folder.
   Set the endpoint to `http://localhost:8000/api/product`, open a TEMU product page and scrape it.
4. `npm run build` should pass before you open a PR.

## The mental model

There are **three surfaces** and **one source of truth**.

| Surface | Code | Runs where |
|---|---|---|
| Storefront | `src/` | Browser (Vite build) |
| API | `api/` (serverless) and `api-server.js` (local Express) | Node |
| Ingestion | `manifest.json`, `content.js`, `popup.js`, `scrape-temu.js` | Chrome / Node |

The single source of truth is `src/data/products.json`. It is **not** fetched at runtime — the
React app imports it, so its contents are baked into the bundle at build time. That is why adding a
product in production means committing the file and redeploying.

Two rules that explain most of the code:

1. **The browser never holds secrets and never sets prices.** Stripe and OpenAI keys live in the
   server process; `/api/checkout` looks prices up in the catalog by product id.
2. **Server logic is shared, not duplicated.** `lib/` holds catalog normalization, OpenAI and Stripe
   calls; both the Vercel functions and the local Express server require the same files.

## Repo map

```
api/                     Vercel serverless functions (one file per route)
  product.js             POST /api/product      add a product → commit to GitHub
  ai-description.js      POST /api/ai-description write sales copy
  checkout.js            POST /api/checkout     create a Stripe Checkout Session
lib/
  catalog.js             price parsing, slugs, dedupe, normalize, read/write JSON
  openai.js              OpenAI chat call (OPENAI_API_KEY)
  checkout.js            Stripe session creation + server-side pricing
  http.js                CORS headers, JSON responses, body size cap
src/
  main.jsx               React entry: Router + CartProvider + routes
  components/
    ProductGrid.jsx      Header, cart button, product grid
    ProductCard.jsx      Card with add-to-cart and image fallback
    ProductDetail.jsx    /products/:slug page
    CartDrawer.jsx       Slide-over cart + checkout redirect
  context/CartContext.jsx  Cart state, persisted to localStorage
  hooks/useCatalog.js    Catalog loader: live API with bundled fallback
  data/products.json     The catalog (source of truth)
  utils/slugify.js       Client-side slug helper
  index.css              Tailwind directives + Fredoka font
api-server.js            Local Express API (dev only)
scrape-temu.js           Playwright search scraper, merges into the catalog
content.js / popup.js    Chrome extension: scraper + popup UI
manifest.json            MV3 manifest
vite.config.js           React plugin, /api proxy, LAN host
```

## Suggested reading order

1. `src/data/products.json` — the shape everything else assumes (read two entries).
2. `lib/catalog.js` — how a product is validated, normalized and slugged.
3. `src/hooks/useCatalog.js` → `src/components/ProductGrid.jsx` — where products come from.
4. `src/context/CartContext.jsx` → `src/components/CartDrawer.jsx` — cart state and checkout.
5. `api-server.js` — every endpoint in one file, easiest place to see the whole API.
6. `api/checkout.js`, `api/product.js`, `api/ai-description.js` — how the same routes work in
   production (raw `req`/`res`, no Express).
7. `content.js` → `popup.js` — how a TEMU page becomes a product.
8. `lib/checkout.js` — server-side pricing and the Stripe request.

## Walkthrough

### `lib/catalog.js` — the product pipeline

Everything that turns unknown input into a catalog entry lives here.

* `parsePrice` — `"$1,234.56"` → `1234.56`. Handles numbers and scraped text.
* `cleanTitleForSlug` — strips `- Temu`, `| Temu` and stray "Temu" from scraped titles.
* `slugify` — NFD-normalizes accents, lowercases, hyphenates, trims edge hyphens.
* `uniqueSlug` — appends `-2`, `-3`… so two products never share a URL.
* `findDuplicate` — dedupe is by `product_url`, the only stable id a TEMU listing has.
* `normalizeProduct` — builds the exact object the React app expects (id, slug, title, price,
  description, `image_urls`, `video_url`, `product_url`).
* `readProducts` / `writeProducts` — used by the local server and scraper. On Vercel these are
  never used for writes; `api/checkout.js` requires the JSON statically so it is bundled.

`src/utils/slugify.js` is a smaller browser copy of the slug rules, because the frontend links to
`/products/:slug` and cannot import CommonJS server code. If you change slug rules, change both.

### `lib/http.js` — request plumbing for the Vercel functions

The three `api/*.js` files have no framework, so this file supplies the pieces Express gives you
for free:

* `setCorsHeaders` / `send` — one set of CORS headers and one JSON responder, so every route
  answers with the same shape and content type.
* `parseBody(req, limit = 256 kB)` — `asBody` normalises a string, a `Buffer`, a body Vercel has
  already parsed, or the request stream into a plain object, so every path gets the same
  validation. Malformed JSON throws a `400`; past `limit` it stops buffering but keeps draining
  the request so the client still receives the `413`. An empty body resolves `{}`, which is why
  routes can treat every field as optional.

### `api-server.js` — local API (Express)

Four routes, all JSON:

| Method | Path | Behaviour |
|---|---|---|
| GET | `/health` | `{ status: "healthy", timestamp }` |
| GET | `/api/products` | Returns the catalog; useful for poking around |
| POST | `/api/product` | Validate → dedupe by URL → normalize → append → write JSON |
| POST | `/api/ai-description` | `{ title, description }` → `{ description }`; 503 without `OPENAI_API_KEY` |
| POST | `/api/checkout` | `{ items: [{ id, quantity }] }` → `{ sessionId, url }`; 503 without `STRIPE_SECRET_KEY` |

Errors are `{ error: "message" }` with a meaningful status: 400 invalid input, 409 duplicate,
503 missing configuration, 500/502 upstream failure. Match that convention when you add routes.

### `api/` — the same routes on Vercel

Vercel hands you raw `req`/`res`, so each file repeats a small `parseBody` and `send` helper. Keep
that duplication: a shared HTTP helper would be nicer, but each function must stay self-contained
for bundling. Differences from the Express version:

* `api/product.js` **requires** `GITHUB_TOKEN` and commits the file through the GitHub Contents API.
  A 409 from GitHub (someone else committed first) is retried once with a fresh read, then surfaces
  as a 409 if the product now exists. The commit message is `Add product: <title>`, which is what
  Vercel's Git integration watches.
* `lib/http.js` owns `setCorsHeaders`, `send` and `parseBody` for all three routes (walkthrough
  above). Use `parseBody` instead of reading `req` yourself — it is the only thing enforcing the
  256 kB cap and the JSON error shape.
* `api/checkout.js` requires `../src/data/products.json` statically. Do not swap that for a
  `fs.readFile` — the bundler only includes files it can see statically.
* `vercel.json` rewrites everything except `/api/*` to `index.html`, so React Router deep links
  work without swallowing API routes.

### `src/` — the storefront

`main.jsx` wraps everything in `CartProvider` and a `BrowserRouter` with three routes: `/`,
`/products`, and `/products/:slug`.

* **CartContext** keeps `{ items, isOpen }`, hydrates from `localStorage` under `dogjams_cart`,
  writes back on every change, and exposes `addItem`, `removeItem`, `updateQuantity`, `clearCart`,
  `totalItems`, `totalPrice`. Adding an item opens the drawer.
* **ProductGrid** gets products from `useCatalog()` and renders `ProductCard`s. An empty catalog
  shows a hint instead of an empty grid.
* **useCatalog** renders `src/data/products.json` immediately — the first paint never waits on the
  network — then replaces it with `GET /api/products` and polls every 15 s while the tab is
  visible. Where that route does not exist (production, where the catalog is bundled) it keeps
  the bundled list and stops polling: no error toast, no console noise. Only one request runs at a
  time, and a failed request leaves the last good list on screen rather than reverting to the
  bundle. **ProductDetail** uses the same hook so a locally scraped product gets a working
  `/products/:slug` page.
* **ProductCard** resolves its URL with `getProductSlug`, tracks a per-card "Added" state for 1.5s,
  and swaps to an inline SVG placeholder on image error.
* **ProductDetail** looks the product up by slug; unknown slugs get a "Product not found" page.
  Multi-image products get a thumbnail strip under the main photo; every product starts on its
  first image, and a broken thumbnail falls back to the inline SVG placeholder.
* **CartDrawer** is always mounted and animates in with Tailwind transforms. Checkout posts only
  `{ id, quantity }` to `/api/checkout`, then sends the browser to the returned Stripe URL. Errors
  render inline. Prices here come from the catalog on the client, but Stripe charges the
  server-side price, so the two can only disagree if the catalog is stale in the browser.

Styling is Tailwind with a Fredoka font. The font `@import` **must stay above** the `@tailwind`
directives in `src/index.css`; CSS requires imports first, and Vite silently drops misplaced ones
(which is exactly the bug that used to break the font in production).

### Chrome extension

Flow: the popup cannot read the page, so it asks the content script.

1. `manifest.json` injects `content.js` into `https://www.temu.com/*` at `document_idle`.
2. Popup queries the active tab and calls `chrome.tabs.sendMessage(tab.id, { action: 'scrape' })`.
3. `content.js` selects the current Temu `Product` record by its product URL
   or goods ID. For photos, it uses the Product image fields and falls back to
   the page’s Open Graph image if necessary. Additional images must come from
   a marked gallery that contains one of those photos. Temu promotion and
   recommendation sections, page-wide image scans, duplicate sizes, and
   non-product CDN paths are excluded. If there is no confirmed photo, the
   popup asks you to reload the gallery rather than guessing.
4. Popup pre-fills title, price and description for editing.
5. **Write with AI** POSTs `{ title, description }` to `/api/ai-description`, derived from the
   configured product endpoint (`/api/product` → `/api/ai-description`). No OpenAI key in the
   browser.
6. **Send to DogJams** POSTs the product to the configured endpoint and reports 200/409/errors.

Permissions worth knowing:

* `host_permissions` pre-approve `dogjams.com`, its subdomains, and `localhost:8000`.
* `optional_host_permissions` plus a `chrome.permissions.request` in the save handler allow any
  other endpoint the user types. That call must stay inside the click handler — Chrome only grants
  permissions requested during a user gesture.
* The endpoint is stored in `localStorage` under `dogjams_endpoint`.

Debugging the extension: `chrome://extensions` → the extension's **Errors** button, then
right-click the popup → **Inspect** for its console, and DevTools on the TEMU page for
`content.js` logs (set `DEBUG = true` in `content.js`).

### `scrape-temu.js`

Standalone Playwright script, run with `npm run scrape`. It opens TEMU's search page
(`TEMU_SEARCH_URL`, defaults to "dog costumes"), waits for `.search-result-item`, reads up to
`MAX_PRODUCTS` cards, then normalizes and **merges** them into the catalog, skipping URLs that
already exist. It exits non-zero on failure. Requires `npx playwright install chromium` first.

## API reference

All endpoints accept and return JSON.

```bash
# Read the catalog (this is what the dashboard polls)
curl http://localhost:8000/api/products
# → [ ...products ]

# Add a product
curl -X POST http://localhost:8000/api/product \
  -H 'Content-Type: application/json' \
  -d '{"title":"Tiny Shark Hoodie","price":"$12.99","product_url":"https://www.temu.com/x.html","image_urls":["https://example.com/a.jpg"]}'
# → { success, message, product }
# → 409 { error: "Product already exists", product } when product_url is already present

# AI copy
curl -X POST http://localhost:8000/api/ai-description \
  -H 'Content-Type: application/json' \
  -d '{"title":"Tiny Shark Hoodie"}'
# → { description: "…" }   |  503 without OPENAI_API_KEY

# Checkout
curl -X POST http://localhost:8000/api/checkout \
  -H 'Content-Type: application/json' \
  -d '{"items":[{"id":"dj-1795628029905-6341","quantity":1}]}'
# → { sessionId, url }      |  400 unknown product / empty cart, 503 without STRIPE_SECRET_KEY
```

## Debugging playbook

| Symptom | Likely cause |
|---|---|
| `Cannot find module @rollup/rollup-…` on build | `node_modules` was copied from another OS. `rm -rf node_modules && npm ci`. |
| Font is not Fredoka in production | The `@import` in `src/index.css` moved below the `@tailwind` lines. |
| Extension: "Failed to read product data" | Content script not injected; reload the TEMU tab. Check that URL looks like a product page. |
| Extension: network error on send | API not running, wrong endpoint, or the host permission was denied. Re-save the endpoint and accept the prompt. |
| `409 Product already exists` | Dedupe on `product_url` — expected when re-sending the same listing. |
| `503 … set GITHUB_TOKEN` | Production function cannot persist products without committing to GitHub. |
| Checkout button shows "Stripe is not configured" | No `STRIPE_SECRET_KEY` in the API environment. |
| AI button fails with 503 | No `OPENAI_API_KEY` in the API environment. |
| A new product does not appear | The catalog is bundled at build time: redeploy (or restart `npm run dev`). |
| Product page 404 | `slug` changed in the JSON. Keep existing slugs stable. |

Every route shares one body cap: **1 MB** on the Express server, **256 kB** per Vercel function,
returned as `413 { error }`. Bodies must be JSON; anything unparseable is `400 { error }` rather
than an HTML error page.

## Technical constraints

Settled decisions, so you do not have to rediscover them:

| Constraint | Value | Why |
|---|---|---|
| Images per product | 10 | Only confirmed product images are collected and capped in `content.js`; `normalizeProduct` also caps and filters the incoming list. Stripe only displays the first one. |
| Request body | 1 MB Express / 256 kB Vercel | Products are text plus image URLs, never file uploads. |
| Catalog storage | `src/data/products.json` | It ships as a static bundle, so a database would add a runtime dependency for zero visible benefit. Revisit when orders, stock or variants need persisting. |
| Catalog freshness | live in dev, rebuilt in prod | `useCatalog` polls the local API; production reads whatever the last deploy bundled. |
| Extension permissions | `activeTab`, `storage`, 3 fixed hosts, optional any-host | A new endpoint needs a `host_permissions` entry or the runtime prompt in `popup.js`. |
| Prices | server-side only | `/api/checkout` re-prices by product id; the browser's numbers are display only. |
| Dedupe key | `product_url` | The only stable identifier a TEMU listing has. |

## Conventions

* CommonJS in `lib/`, `api/`, `api-server.js` and scripts; ES modules in `src/` and
  `vite.config.js`. Do not mix them in one file — that was the old scraper bug.
* Server errors: `{ error }` plus an accurate status code. Never return 200 for a failed write.
* Product shape changes belong in `lib/catalog.js` **and** whatever renders them.
* Keep secrets in `.env` (gitignored) locally and in Vercel environment variables in production.
  Only `VITE_*` values reach the browser.
* No database. If you need orders or inventory, add real storage rather than growing the JSON file.

## Common changes, and where they go

* **Price/copy tweak** → `src/data/products.json`.
* **New endpoint** → `api/<route>.js` + matching route in `api-server.js`, shared logic in `lib/`.
* **Cart behaviour or totals** → `src/context/CartContext.jsx`.
* **Scraping a new field** → `content.js` (extraction) and `lib/catalog.js` (persistence).
* **Different TEMU search** → `TEMU_SEARCH_URL` env var for the scraper.
* **Styling** → Tailwind classes in components; theme in `tailwind.config.js`.


## Owner unlock and the editing APIs

Start at `popup.html`. The password form in `popup.js` posts the passphrase to
`/api/owner-session` over HTTPS in production. There are no credentials in the
manifest or deployed storefront. The server checks its sensitive environment
variables in `lib/owner-auth.js` and signs a random, 8-hour session. Only that
pass is held in `chrome.storage.session`, scoped to the selected DogJams
endpoint. The popup does not forward credentials to arbitrary hosts or follow
redirects. Closing the popup keeps a valid session; **Lock** clears this
browser's copy. Rotating the password or signing key invalidates all passes
on the new deployment. A pass already issued remains valid on the server until
expiry or a key/password rotation; local Lock is not per-pass server revocation.

Both `api/product.js` and `api/ai-description.js` validate the bearer
token before reading the request body or touching GitHub or OpenAI.
`api-server.js` enforces the same checks locally. Checkout and the catalog
are not owner routes. Missing configuration is fail-closed. Unlock requests are
limited per peer in each process; this backstop is not shared across Vercel
instances. Use a strong unique password; optionally layer on Vercel's
route-scoped rate limiter for stronger enforcement across instances.

For local work, use a different password from production and generate a
local signing key with Node's `crypto.randomBytes(32)`. Keep both values
in the ignored `.env`. Run `node --test tests/owner-auth.test.cjs`.

Run `node --test tests/product-photos.test.cjs` to verify current-product photos, embedded recommendations, and no-photo fallback.
