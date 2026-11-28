// Shared HTTP plumbing for the Vercel functions in api/.
// Each route file used to copy-paste CORS headers, body parsing and the JSON
// responder; keeping them here means a fix (or a limit) applies to all three.
//
// Vercel functions have no Express, so this is plain Node: read the stream,
// parse it, write a status + JSON body.

// A product is text plus image URLs, so a quarter of a megabyte is generous.
// The old parser had no cap at all and would buffer anything it was sent.
const MAX_BODY_BYTES = 256 * 1024;

function httpError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function setCorsHeaders(res, methods = 'POST, OPTIONS') {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', methods);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Content-Type', 'application/json');
}

function send(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.end(JSON.stringify(payload));
}

function parseJson(raw) {
  if (!raw.trim()) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw httpError('Request body must be valid JSON', 400);
  }
  return parsed && typeof parsed === 'object' ? parsed : {};
}

/**
 * Read a JSON body, rejecting anything larger than `limit`.
 * Resolves `{}` for an empty body so every route can use optional fields.
 */
function parseBody(req, limit = MAX_BODY_BYTES) {
  // Vercel may hand us an already-parsed body; use it rather than reading a
  // stream that has already been consumed.
  if (req.body !== undefined && req.body !== null && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return Promise.resolve(req.body);
  }
  if (typeof req.body === 'string') {
    return Promise.resolve().then(() => parseJson(req.body));
  }
  if (Buffer.isBuffer(req.body)) {
    return Promise.resolve().then(() => parseJson(req.body.toString('utf8')));
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;

    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > limit) {
        // Stop buffering but keep draining so the response can still be sent.
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (tooLarge) {
        reject(httpError(`Request body exceeds the ${Math.round(limit / 1024)} kB limit`, 413));
        return;
      }
      try {
        resolve(parseJson(Buffer.concat(chunks).toString('utf8')));
      } catch (error) {
        reject(error);
      }
    });

    req.on('error', reject);
  });
}

module.exports = { MAX_BODY_BYTES, httpError, setCorsHeaders, send, parseBody };
