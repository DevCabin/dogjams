// Vercel serverless function: POST /api/product
// Accepts scraped product data from the DogJams Chrome extension and commits the
// updated catalog to GitHub, which triggers a Vercel rebuild.
//
// GITHUB_TOKEN is required: serverless filesystems are per-invocation, so there is
// nowhere durable to write a new product except the repo itself.

const {
  normalizeProduct,
  validateProduct,
  findDuplicate,
} = require('../lib/catalog');

const GITHUB_OWNER = process.env.GITHUB_OWNER || 'DevCabin';
const GITHUB_REPO = process.env.GITHUB_REPO || 'dogjams';
const GITHUB_PATH = process.env.GITHUB_PATH || 'src/data/products.json';
const GITHUB_BRANCH = process.env.GITHUB_BRANCH || 'main';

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

function githubHeaders(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'dogjams-api',
    'Content-Type': 'application/json',
  };
}

async function getGitHubFile(token) {
  const url = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${GITHUB_PATH}?ref=${GITHUB_BRANCH}`;
  const res = await fetch(url, { headers: githubHeaders(token) });
  if (!res.ok) {
    throw new Error(`GitHub GET failed: ${res.status} ${await res.text()}`);
  }
  const data = await res.json();
  const content = Buffer.from(data.content, 'base64').toString('utf-8');
  const parsed = JSON.parse(content);
  return { sha: data.sha, products: Array.isArray(parsed) ? parsed : [] };
}

async function commitProducts(token, products, sha, productTitle) {
  const url = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${GITHUB_PATH}`;
  const content = Buffer.from(`${JSON.stringify(products, null, 2)}\n`).toString('base64');

  const res = await fetch(url, {
    method: 'PUT',
    headers: githubHeaders(token),
    body: JSON.stringify({
      message: `Add product: ${productTitle}`,
      content,
      sha,
      branch: GITHUB_BRANCH,
    }),
  });

  if (res.status === 409) {
    const conflict = new Error('Catalog changed while this product was being added');
    conflict.conflict = true;
    throw conflict;
  }
  if (!res.ok) {
    throw new Error(`GitHub PUT failed: ${res.status} ${await res.text()}`);
  }
  return res.json();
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

  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    send(res, 503, {
      error: 'Server is not configured: set GITHUB_TOKEN so products can be committed to the catalog.',
    });
    return;
  }

  try {
    const body = await parseBody(req);
    const invalid = validateProduct(body);
    if (invalid) {
      send(res, 400, { error: invalid });
      return;
    }

    let { products, sha } = await getGitHubFile(token);

    const duplicate = findDuplicate(products, body.product_url);
    if (duplicate) {
      send(res, 409, { error: 'Product already exists', product: duplicate });
      return;
    }

    let product = normalizeProduct(body, products);
    products.push(product);

    try {
      await commitProducts(token, products, sha, product.title);
    } catch (error) {
      if (!error.conflict) throw error;

      // Another save landed at the same time: re-read and retry once.
      ({ products, sha } = await getGitHubFile(token));
      const racedDuplicate = findDuplicate(products, body.product_url);
      if (racedDuplicate) {
        send(res, 409, { error: 'Product already exists', product: racedDuplicate });
        return;
      }
      product = normalizeProduct(body, products);
      products.push(product);
      await commitProducts(token, products, sha, product.title);
    }

    send(res, 200, {
      success: true,
      message: 'Product added successfully',
      product,
    });
  } catch (error) {
    console.error('Error adding product:', error);
    send(res, 500, { error: 'Failed to add product', detail: error.message });
  }
};
