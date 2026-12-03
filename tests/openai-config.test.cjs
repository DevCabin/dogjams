const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateDescription } = require('../lib/openai');

test('uses the configured production alias while preferring the standard key', async () => {
  const saved = { OPENAI_API_KEY: process.env.OPENAI_API_KEY, OPENAI_KEY: process.env.OPENAI_KEY, fetch: global.fetch };
  let authorization;
  global.fetch = async (_url, options) => {
    authorization = options.headers.Authorization;
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'Fixture copy' } }] }) };
  };
  try {
    process.env.OPENAI_KEY = 'legacy-fixture';
    delete process.env.OPENAI_API_KEY;
    assert.equal(await generateDescription({title:'Fixture costume'}), 'Fixture copy');
    assert.equal(authorization, 'Bearer legacy-fixture');
    process.env.OPENAI_API_KEY = 'canonical-fixture';
    await generateDescription({title:'Fixture costume'});
    assert.equal(authorization, 'Bearer canonical-fixture');
    process.env.OPENAI_API_KEY = '   ';
    await generateDescription({title:'Fixture costume'});
    assert.equal(authorization, 'Bearer legacy-fixture');
    delete process.env.OPENAI_KEY;
    authorization = undefined;
    await assert.rejects(generateDescription({title:'Fixture costume'}), { statusCode: 503 });
    assert.equal(authorization,undefined);
  } finally {
    for (const key of ['OPENAI_API_KEY','OPENAI_KEY']) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    global.fetch = saved.fetch;
  }
});
