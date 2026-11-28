// Vercel serverless function: POST /api/ai-description
// Generates product sales copy with OpenAI. Requires OPENAI_API_KEY.

const { generateDescription } = require('../lib/openai');
const { parseBody, send, setCorsHeaders } = require('../lib/http');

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
    const description = await generateDescription(body);
    send(res, 200, { description });
  } catch (error) {
    console.error('AI description error:', error);
    send(res, error.statusCode || 500, { error: error.message || 'Failed to generate description' });
  }
};
