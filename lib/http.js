// Shared HTTP plumbing for the Vercel functions in api/.
// Each route file used to copy-paste CORS headers, body parsing and the JSON
// responder; keeping them here means a fix (or a limit) applies to all three.
//
// Vercel functions have no Express, so this is plain Node: read the stream,
// parse it, write a status + JSON body.

// A product is text plus image URLs, so a quarter of a megabyte is generous.
const MAX_BODY_BYTES = 256 * 1024;

function httpError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function setCorsHeaders(res, { authorization = false } = {}) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', authorization ? 'Content-Type, Authorization' : 'Content-Type');
  res.setHeader('Content-Type', 'application/json');
}

function send(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.end(JSON.stringify(payload));
}

/** A JSON object from a string, a Buffer, or a body Vercel already parsed. */
function asBody(value) {
  const raw = Buffer.isBuffer(value) ? value.toString('utf8') : value;
  if (typeof raw !== 'string') return raw && typeof raw === 'object' ? raw : {};
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw httpError('Request body must be valid JSON', 400);
  }
}

/**
 * Read a JSON body, rejecting anything larger than `limit`.
 * Resolves `{}` for an empty body so every route can treat fields as optional.
 * If Vercel already parsed the body, that is used as-is (its own cap applies).
 */
function parseBody(req, limit = MAX_BODY_BYTES) {
  if (req.body !== undefined && req.body !== null) {
    try {
      const existing = req.body;
      const measured = Buffer.isBuffer(existing) || typeof existing === 'string'
        ? Buffer.byteLength(existing) : Buffer.byteLength(JSON.stringify(existing));
      if (measured > limit) throw httpError('Request body too large', 413);
      return Promise.resolve(asBody(existing));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;

    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      // Keep draining after the cap so the 413 response can still be sent.
      if (size > limit) tooLarge = true;
      else chunks.push(chunk);
    });

    req.on('end', () => {
      if (tooLarge) {
        reject(httpError(`Request body exceeds the ${Math.round(limit / 1024)} kB limit`, 413));
        return;
      }
      try {
        resolve(asBody(Buffer.concat(chunks).toString('utf8')));
      } catch (error) {
        reject(error);
      }
    });

    req.on('error', reject);
  });
}

module.exports = { setCorsHeaders, send, parseBody };
