// Local development API used by the storefront and by the Chrome extension.
// Mirrors the Vercel functions in api/ but writes to src/data/products.json.
//
//   npm run api            -> http://localhost:8000
//   npm run dev            -> Vite on :5173, proxying /api here
//
// Environment variables (optional locally):
//   OPENAI_API_KEY    enables POST /api/ai-description
//   STRIPE_SECRET_KEY enables POST /api/checkout
//   APP_ORIGIN        overrides the Stripe success/cancel origin

// Load .env for local development; Vercel injects real environment variables.
require('dotenv').config();

const express = require('express');
const cors = require('cors');

const {
  readProducts,
  writeProducts,
  normalizeProduct,
  validateProduct,
  findDuplicate,
} = require('./lib/catalog');
const { generateDescription } = require('./lib/openai');
const { ownerFailure } = require('./lib/owner-auth');
const ownerSession = require('./api/owner-session');
const { createCheckoutSession, resolveOrigin } = require('./lib/checkout');

const app = express();
const PORT = process.env.PORT || 8000;

app.use(cors());
// Products are text plus image URLs; anything larger is a mistake or an attack.
app.use(express.json({ limit: '1mb' }));

app.get('/health', (_req, res) => {
  res.json({ status: 'healthy', timestamp: new Date().toISOString() });
});

function requireOwner(req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  const denied = ownerFailure(req);
  if (denied) return res.status(denied.status).json({ error: denied.error });
  return next();
}

app.post('/api/owner-session', ownerSession);

// Receive a product from the authenticated Chrome extension.
app.post('/api/product', requireOwner, (req, res) => {
  const body = req.body || {};
  const invalid = validateProduct(body);
  if (invalid) return res.status(400).json({ error: invalid });

  const products = readProducts();
  const duplicate = findDuplicate(products, body.product_url);
  if (duplicate) {
    return res.status(409).json({ error: 'Product already exists', product: duplicate });
  }

  const product = normalizeProduct(body, products);
  products.push(product);

  try {
    writeProducts(products);
  } catch (error) {
    console.error('Error writing catalog:', error);
    return res.status(500).json({ error: 'Failed to write catalog', detail: error.message });
  }

  return res.json({ success: true, message: 'Product added successfully', product });
});

app.get('/api/products', (_req, res) => {
  res.json(readProducts());
});

app.post('/api/ai-description', requireOwner, async (req, res) => {
  try {
    const description = await generateDescription(req.body || {});
    return res.json({ description });
  } catch (error) {
    return res.status(error.statusCode || 500).json({ error: error.message });
  }
});

app.post('/api/checkout', async (req, res) => {
  try {
    const session = await createCheckoutSession({
      cartItems: req.body?.items,
      catalog: readProducts(),
      origin: resolveOrigin(req),
    });
    return res.json(session);
  } catch (error) {
    return res.status(error.statusCode || 500).json({ error: error.message });
  }
});

app.use((_req, res) => res.status(404).json({ error: 'Not found' }));

// Keep the JSON error contract even when Express rejects the body itself.
app.use((error, _req, res, _next) => {
  if (error?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request body too large (max 1mb)' });
  }
  if (error instanceof SyntaxError && 'body' in error) {
    return res.status(400).json({ error: 'Request body must be valid JSON' });
  }
  console.error('Unhandled API error:', error);
  return res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, () => {
  console.log(`DogJams API running on http://localhost:${PORT}`);
  console.log(`  GET  /health              - health check`);
  console.log(`  GET  /api/products        - list the catalog`);
  console.log(`  POST /api/product         - add a product (extension)`);
  console.log(`  POST /api/ai-description  - write sales copy (needs OPENAI_API_KEY)`);
  console.log(`  POST /api/checkout        - create a Stripe session (needs STRIPE_SECRET_KEY)`);
});
