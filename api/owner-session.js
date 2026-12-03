const { parseBody, send, setCorsHeaders } = require('../lib/http');
const { config, matchesPassword, mintSession, takeAttempt } = require('../lib/owner-auth');

module.exports = async (req, res) => {
  setCorsHeaders(res, { authorization: true });
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  const auth = config();
  if (!auth) {
    const needsPassword = !process.env.DOGJAMS_OWNER_PASSWORD || process.env.DOGJAMS_OWNER_PASSWORD.length < 16;
    return send(res, 503, { error: needsPassword
      ? 'Set a DogJams owner password of at least 16 characters in Vercel, then redeploy.'
      : 'Owner access is not configured. Check the server signing key and redeploy.' });
  }
  const retry = takeAttempt(req);
  if (retry) {
    res.setHeader('Retry-After', String(retry));
    return send(res, 429, { error: 'Too many unlock attempts. Try again later.' });
  }
  let body;
  try { body = await parseBody(req, 2048); }
  catch (error) { return send(res, error.statusCode || 400, { error: 'Invalid unlock request.' }); }
  if (!matchesPassword(body.password, auth.password)) {
    return send(res, 401, { error: 'Password did not match.' });
  }
  return send(res, 200, mintSession(auth.key));
};
