// Stripe Checkout helpers, shared by the local dev server and the Vercel function.
// The browser only ever sends product ids and quantities; prices come from the
// catalog so a tampered cart cannot change what Stripe charges.

const { parsePrice } = require('./catalog');

const STRIPE_SESSIONS_URL = 'https://api.stripe.com/v1/checkout/sessions';

function httpError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

/** Origin used for Stripe's success/cancel redirects. */
function resolveOrigin(req) {
  if (process.env.APP_ORIGIN) return process.env.APP_ORIGIN.replace(/\/$/, '');
  const origin = req?.headers?.origin;
  if (origin) return String(origin).replace(/\/$/, '');
  return 'http://localhost:5173';
}

function buildLineItems(cartItems, catalog) {
  if (!Array.isArray(cartItems) || cartItems.length === 0) {
    throw httpError('Your cart is empty', 400);
  }
  if (cartItems.length > 50) throw httpError('Too many items in one checkout', 400);

  return cartItems.map((item) => {
    const product = catalog.find((entry) => String(entry.id) === String(item?.id));
    if (!product) throw httpError(`Unknown product: ${item?.id ?? '(missing id)'}`, 400);

    const quantity = Math.max(1, Math.min(99, Math.floor(Number(item?.quantity) || 1)));
    const unitAmount = Math.round(parsePrice(product.price) * 100);
    if (!unitAmount) throw httpError(`Product has no price: ${product.title}`, 400);

    return { product, quantity, unitAmount };
  });
}

async function createCheckoutSession({ cartItems, catalog, origin }) {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) throw httpError('Stripe is not configured: set STRIPE_SECRET_KEY', 503);

  const lineItems = buildLineItems(cartItems, catalog);

  const params = new URLSearchParams();
  params.set('mode', 'payment');
  params.set('success_url', `${origin}/?checkout=success`);
  params.set('cancel_url', `${origin}/?checkout=cancelled`);

  lineItems.forEach((line, index) => {
    const prefix = `line_items[${index}]`;
    params.set(`${prefix}[quantity]`, String(line.quantity));
    params.set(`${prefix}[price_data][currency]`, 'usd');
    params.set(`${prefix}[price_data][unit_amount]`, String(line.unitAmount));
    params.set(`${prefix}[price_data][product_data][name]`, String(line.product.title).slice(0, 120));
    params.set(`${prefix}[price_data][product_data][metadata][product_id]`, String(line.product.id));
    const image = line.product.image_urls?.[0];
    if (image) params.set(`${prefix}[price_data][product_data][images][0]`, image);
  });

  const res = await fetch(STRIPE_SESSIONS_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params.toString(),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.url) {
    throw httpError(data?.error?.message || 'Stripe did not create a checkout session', 502);
  }

  return { sessionId: data.id, url: data.url };
}

module.exports = { createCheckoutSession, resolveOrigin };
