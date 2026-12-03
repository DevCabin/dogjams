const { createHash, createHmac, randomBytes, timingSafeEqual } = require('node:crypto');
const { isIP } = require('node:net');

const TTL_SECONDS = 8 * 60 * 60;
const WINDOW_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 8;
const buckets = new Map();
let reportedConfigIssue = false;

function config() {
  const password = process.env.DOGJAMS_OWNER_PASSWORD;
  const secret = process.env.DOGJAMS_SESSION_SECRET;
  const passwordReady = typeof password === 'string' && password.length >= 16;
  const signingKeyReady = typeof secret === 'string' && /^[a-f0-9]{64}$/i.test(secret);
  if (!passwordReady || !signingKeyReady) {
    if (process.env.VERCEL && !reportedConfigIssue) {
      reportedConfigIssue = true;
      console.error('DogJams owner config unavailable', {
        passwordPresent: Boolean(password), passwordReady,
        signingKeyPresent: Boolean(secret), signingKeyReady,
      });
    }
    return null;
  }
  // Changing the owner password or the random signing key invalidates sessions.
  const key = createHmac('sha256', Buffer.from(secret, 'hex')).update('dogjams-owner-v1\0').update(password).digest();
  return { password, key };
}

function matchesPassword(value, password) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > 512) return false;
  const hash = input => createHash('sha256').update(input).digest();
  return timingSafeEqual(hash(value), hash(password));
}

function sign(body, key) {
  return createHmac('sha256', key).update(body).digest();
}

function mintSession(key, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  const exp = iat + TTL_SECONDS;
  const body = Buffer.from(JSON.stringify({ aud: 'dogjams-owner', iat, exp, nonce: randomBytes(16).toString('hex') })).toString('base64url');
  return { token: body + '.' + sign(body, key).toString('base64url'), expiresAt: exp * 1000 };
}

function hasValidSession(value, key, now = Date.now()) {
  if (typeof value !== 'string' || value.length > 768) return false;
  const match = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (!match) return false;
  const [, body, signature] = match;
  const provided = Buffer.from(signature, 'base64url');
  if (provided.length !== 32 || provided.toString('base64url') !== signature ||
      !timingSafeEqual(sign(body, key), provided)) return false;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    const seconds = Math.floor(now / 1000);
    return p?.aud === 'dogjams-owner' && Number.isInteger(p.iat) && Number.isInteger(p.exp) &&
      p.iat <= seconds && p.exp > seconds && p.exp - p.iat === TTL_SECONDS;
  } catch {
    return false;
  }
}

function ownerFailure(req) {
  const auth = config();
  if (!auth) return { status: 503, error: 'Owner access is not configured.' };
  if (!hasValidSession(req.headers?.authorization, auth.key)) {
    return { status: 401, error: 'Unlock DogJams to continue.' };
  }
  return null;
}

function attemptKey(req) {
  // Only use the IP set by the platform, or the actual local peer.
  const candidate = process.env.VERCEL ? req.headers?.['x-vercel-forwarded-for'] : req.socket?.remoteAddress;
  const ip = typeof candidate === 'string' ? candidate.split(',')[0].trim() : '';
  return isIP(ip) ? ip : 'unknown';
}

function takeAttempt(req, now = Date.now()) {
  // Best-effort backstop. Production also uses a route-scoped Vercel WAF limit
  // because memory is not shared across serverless instances.
  for (const [key, bucket] of buckets) if (bucket.until <= now) buckets.delete(key);
  const key = attemptKey(req);
  if (!buckets.has(key) && buckets.size >= 4096) return 60;
  const bucket = buckets.get(key) || { attempts: 0, until: now + WINDOW_MS };
  if (bucket.attempts >= MAX_ATTEMPTS) return Math.max(1, Math.ceil((bucket.until - now) / 1000));
  bucket.attempts++;
  buckets.set(key, bucket);
  return 0;
}

module.exports = { config, hasValidSession, matchesPassword, mintSession, ownerFailure, takeAttempt, TTL_SECONDS };
