// Vercel serverless function: POST /api/checkout
// Creates a Stripe Checkout Session and returns its hosted URL.
// Requires STRIPE_SECRET_KEY in the deployment environment.

const { createCheckoutSession, resolveOrigin } = require('../lib/checkout');
// Required statically so Vercel bundles the catalog with this function.
const catalog = require('../src/data/products.json');

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Content-Type', 'application/json');
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

function send(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.end(JSON.stringify(payload));
}

module.exports = async (req, res) => {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }
  if (req.method !== 'POST') {
    send(res, 405, { error: 'Method not allowed' });
    return;
  }

  try {
    const body = await parseBody(req);
    const session = await createCheckoutSession({
      cartItems: body.items,
      catalog,
      origin: resolveOrigin(req),
    });
    send(res, 200, session);
  } catch (error) {
    console.error('Checkout error:', error);
    send(res, error.statusCode || 500, { error: error.message || 'Checkout failed' });
  }
};
