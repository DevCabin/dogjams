# DogJams

DogJams is a small e-commerce storefront for dog costumes **and** the tooling that fills its
catalog. Products are sourced from TEMU listings by a Chrome extension, edited by hand in the
extension popup (optionally with AI-written sales copy), and committed straight into the site's
catalog JSON — which triggers a redeploy, so the shop updates without a database or admin panel.

In other words: there is **no CMS, no database and no accounts**. The catalog is
[`src/data/products.json`](src/data/products.json), the cart lives in `localStorage`, and every
product change ends up as a Git commit.

## How the pieces fit together

```
TEMU product page
  │  content.js (scrapes JSON-LD → OpenGraph → CSS selectors)
  ▼
Chrome extension popup  ── POST /api/product ──►  api/product.js (Vercel function)
  │  title / price / description edits                 │  dedupe by product_url
  │  "Write with AI" ── POST /api/ai-description ──►   │  normalize + slug
  ▼                                                   ▼
Stripe Checkout  ◄── POST /api/checkout          GitHub commit to
(from the cart)      (prices come from the          src/data/products.json
                      catalog, not the browser)            │
                                                           ▼
                                    Vercel rebuild → storefront shows the product
```

The same API also runs locally through `api-server.js` (Express) so you can develop the storefront,
the extension and the endpoints without deploying anything. The storefront renders the catalog
bundled into the build, then upgrades to `GET /api/products` whenever that route exists — so a
product scraped locally shows up in the dashboard within about 15 seconds, no restart needed.

## Tech stack

| Layer | Choice |
|---|---|
| Storefront | React 18 + React Router 7, Vite 5, Tailwind CSS 3 |
| State | React context + `localStorage` (cart only) |
| Local API | Express 5 (`api-server.js`) |
| Production API | Vercel serverless functions in `api/` |
| Payments | Stripe Checkout Sessions (created server-side) |
| Copywriting | OpenAI `gpt-4o-mini` via `lib/openai.js` |
| Ingestion | Chrome MV3 extension (`content.js`, `popup.js`) and a Playwright scraper |
| Catalog | A JSON file in the repo |

## Quick start

Requires Node 18+ (Node 20+ recommended).

```bash
npm ci                 # install from the lockfile
cp .env.example .env   # set local owner credentials; Stripe/OpenAI remain optional

npm run api            # terminal 1 — Express API on http://localhost:8000
npm run dev            # terminal 2 — storefront on http://localhost:5173
```

`npm run dev` proxies `/api/*` to port 8000, so cart checkout and AI copy work locally exactly as
they do in production. Without keys, those two endpoints return a clear `503` and the rest of the
site works normally.

### Load the Chrome extension

The extension is loaded unpacked; it is not in the Chrome Web Store.

1. `npm run api` (or point the extension at production).
2. Open `chrome://extensions/`, enable **Developer mode**, click **Load unpacked**, select this repo
   folder (the one containing `manifest.json`).
3. Visit a TEMU product page, click the **DJ** icon, review the preview, then **Send to DogJams**.
4. Enter your owner password in the popup, then unlock. The extension holds only an
   8-hour session pass in Chrome memory. It reuses that pass when you reopen the popup
   until expiry, **Lock DogJams**, an endpoint change, or a browser restart.
5. The supported endpoints are `https://dogjams.com/api/product` and your local loopback API
   (`http://localhost:8000/api/product` by default). Preview credentials never need to be used
   with an arbitrary host.

### Scrape search results instead

```bash
npx playwright install chromium
npm run scrape        # merges new listings into src/data/products.json
```

## Environment variables

Copy [`.env.example`](.env.example) to `.env`. Anything prefixed `VITE_` is shipped to the browser,
so **never** put a secret there.

| Name | Used by | Purpose |
|---|---|---|
| `VITE_CHECKOUT_ENDPOINT` | storefront | Cart POST target, defaults to `/api/checkout` |
| `STRIPE_SECRET_KEY` | `api/checkout.js`, `api-server.js` | Creates Stripe Checkout Sessions |
| `OPENAI_API_KEY` | `api/ai-description.js`, `api-server.js` | Writes product sales copy |
| `GITHUB_TOKEN` | `api/product.js` | Fine-grained token with **Contents: Read & write**; required in production |
| `GITHUB_OWNER` / `GITHUB_REPO` / `GITHUB_BRANCH` / `GITHUB_PATH` | `api/product.js` | Override the commit target (defaults to this repo and `main`) |
| `APP_ORIGIN` | `lib/checkout.js` | Public origin for Stripe redirects; falls back to the request `Origin` |

## The catalog

Each entry in `src/data/products.json` is imported directly by the storefront:

```json
{
  "id": "dj-1795628029905-6341",
  "slug": "guitar-playing-dog-guitar-shaped-costume",
  "title": "Guitar Playing Dog Costume",
  "price": 24.99,
  "description": "One or two playful paragraphs…",
  "image_urls": ["https://img.kwcdn.com/…"],
  "video_url": "",
  "product_url": "https://www.temu.com/…"
}
```

* `slug` drives `/products/:slug` and is generated from the title with TEMU branding stripped
  (` - Temu` suffixes, the word "Temu", en/em dashes). Collisions get `-2`, `-3`, … appended.
* `product_url` is the dedupe key: the same TEMU listing can only be added once.
* `price` is a number; anything scraped as text is normalized to two decimals.
* `image_urls` holds up to 10 gallery photos, hotlinked from TEMU's CDN rather than copied, so they
  can disappear upstream. The extension trusts current-product metadata and a matching gallery,
  not page-wide image matches. Tag icons, cart badges and renders narrower than 200 px are stripped
  when a product is saved, and the product page shows the rest as a thumbnail strip.

### Three ways to add a product

1. **Extension (normal path):** scrape → edit → Send. In production this commits the JSON and
   triggers a rebuild.
2. **API by hand:** obtain an owner session from the local unlock route, then send its bearer token with the product request
   (see [DEVELOPERS.md](DEVELOPERS.md#api-reference)).
3. **Edit the JSON:** fine for fixes to copy or prices; keep `slug` stable so existing links work.

## Deployment (Vercel)

1. Import the repo into Vercel. Framework preset: **Vite**; build `npm run build`; output `dist`.
2. Add `STRIPE_SECRET_KEY`, `OPENAI_API_KEY` and `GITHUB_TOKEN` as environment variables.
   Set `DOGJAMS_OWNER_PASSWORD` (a unique passphrase of 16+ characters) and
   `DOGJAMS_SESSION_SECRET` (32 random bytes encoded as 64 hex characters) as sensitive
   variables. Missing or invalid auth configuration locks imports and AI copy without affecting checkout.
   `GITHUB_TOKEN` is not optional — Vercel's filesystem is per-invocation, so `/api/product`
   refuses to accept products it cannot commit.
3. `vercel.json` rewrites non-`/api` routes to `index.html` for React Router.
4. Stripe redirects land on `/?checkout=success` or `/?checkout=cancelled`.
5. Request bodies are capped at 1 MB on the Express server and 256 kB per function. Products are
   text plus image URLs, so this only ever catches mistakes and abuse.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Vite dev server with React Fast Refresh, `/api` proxied to :8000 |
| `npm run build` | Production build into `dist/` |
| `npm run preview` | Serve the built app locally |
| `npm run api` | Express API on :8000 (products, AI copy, checkout) |
| `npm run scrape` | Playwright scraper that merges TEMU search results into the catalog |

## Project structure

```
├── api/                     Vercel functions: product, ai-description, checkout
├── lib/                     Shared server logic: catalog, OpenAI, Stripe, HTTP helpers
├── src/
│   ├── components/          ProductGrid, ProductCard, ProductDetail, CartDrawer
│   ├── context/             CartContext (localStorage-backed cart)
│   ├── hooks/useCatalog.js  Live catalog via /api/products, bundled fallback
│   ├── data/products.json   The catalog
│   ├── utils/slugify.js     Client-side slug helper (mirrors lib/catalog.js)
│   ├── main.jsx             Routes
│   └── index.css            Tailwind entry point
├── api-server.js            Local Express API used by `npm run api`
├── scrape-temu.js           Playwright search scraper
├── content.js / popup.js    Chrome extension (scraper + UI)
├── manifest.json            MV3 manifest for the extension
├── DEVELOPERS.md            Guided tour of the code
└── vercel.json              SPA rewrites
```

## Known limitations

* **Single owner.** Imports and AI copy require an owner session. Buyers do not authenticate.
  The unlock endpoint has a per-instance rate-limit backstop; a project-level limit can also
  be enabled in Vercel for stronger cross-instance enforcement.
* **In production, products appear only after a rebuild**, because the catalog is bundled at
  build time. Locally the dashboard polls `GET /api/products` every 15 seconds, so scraped
  products appear without restarting anything.
* **Stripe checkout has no order persistence or webhook** — payment succeeds, but there is no order
  record, email or fulfilment hook yet.
* **Images and prices belong to TEMU listings.** Confirm licensing and re-check prices before
  selling; several catalog prices are still the extension's 24.99 default.
* **The scraper is best-effort.** TEMU changes markup and blocks automation; the extension is the
  more reliable path.
* **Cards do not gate on stock**, and the catalog has no variants, sizes or shipping rules.

## Docs

* [DEVELOPERS.md](DEVELOPERS.md) — file-by-file walkthrough, API reference, debugging playbook.

## License

MIT
