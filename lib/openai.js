// Server-side copywriting helper. The OpenAI key never leaves the server.

const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';

const SYSTEM_PROMPT =
  'You are a witty, persuasive e-commerce copywriter who writes fun, engaging sales copy ' +
  'for pet products sold on DogJams. Keep it to 1-2 short paragraphs. Be playful but clear.';

function httpError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

async function generateDescription({ title, description } = {}) {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) throw httpError('Title is required', 400);

  const apiKey = process.env.OPENAI_API_KEY?.trim() || process.env.OPENAI_KEY?.trim();
  if (!apiKey) throw httpError('OpenAI is not configured: set OPENAI_API_KEY or OPENAI_KEY', 503);

  const res = await fetch(OPENAI_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content:
            `Write fun, compelling sales copy for a product titled "${cleanTitle}". ` +
            `Current description: ${String(description || '').trim() || '(none provided)'}.`,
        },
      ],
      temperature: 0.8,
      max_tokens: 300,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw httpError(data?.error?.message || `OpenAI returned status ${res.status}`, 502);
  }

  const text = data.choices?.[0]?.message?.content?.trim();
  if (!text) throw httpError('OpenAI returned an empty description', 502);
  return text;
}

module.exports = { generateDescription };
