const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomBytes } = require('node:crypto');
const sessionHandler = require('../api/owner-session');
const productHandler = require('../api/product');
const aiHandler = require('../api/ai-description');
const checkoutHandler = require('../api/checkout');
const auth = require('../lib/owner-auth');

const password = 'test-only owner passphrase';
process.env.DOGJAMS_OWNER_PASSWORD = password;
process.env.DOGJAMS_SESSION_SECRET = randomBytes(32).toString('hex');
delete process.env.VERCEL;
process.env.GITHUB_TOKEN = 'fixture-not-a-real-token';
delete process.env.STRIPE_SECRET_KEY;

async function invoke(handler, request = {}) {
  const headers = {};
  let ended;
  const req = { method:'POST', body:{}, headers:{}, socket:{remoteAddress:'192.0.2.4'}, ...request };
  const res = { statusCode:200, setHeader(k,v){headers[k]=v}, end(body){ended = body && JSON.parse(body)} };
  await handler(req,res);
  return { status:res.statusCode, body:ended, headers };
}

test('unlock returns a signed pass, with no cache or password', async () => {
  assert.equal((await invoke(sessionHandler,{body:{password:'wrong'}})).status,401);
  const r = await invoke(sessionHandler,{body:{password}});
  assert.equal(r.status,200);
  assert.equal(r.headers['Cache-Control'],'no-store');
  assert.equal(typeof r.body.token,'string');
  assert.equal(r.body.password,undefined);
  assert.equal(auth.hasValidSession('Bearer '+r.body.token, auth.config().key),true);
});

test('missing or invalid passes stop both editing handlers before any work', async () => {
  for(const h of [productHandler,aiHandler]) {
    assert.equal((await invoke(h)).status,401);
    assert.equal((await invoke(h,{ headers:{authorization:'Bearer invalid'} })).status,401);
    const route = await invoke(h,{method:'OPTIONS'});
    assert.equal(route.status,204);
    assert.match(route.headers['Access-Control-Allow-Headers'],/Authorization/);
  }
  assert.notEqual((await invoke(checkoutHandler)).status,401);
});

test('a valid pass reaches both handler validators without touching providers', async () => {
  const {token} = auth.mintSession(auth.config().key);
  for(const h of [productHandler,aiHandler]){
    const r = await invoke(h,{ headers:{authorization:'Bearer '+token},body:'not JSON' });
    assert.equal(r.status,400);
  }
});

test('passes expire, cannot be modified, and rotate with the password', () => {
  const now=1700000000000;
  const initial=auth.config().key;
  const {token}=auth.mintSession(initial,now);
  assert.ok(auth.hasValidSession('Bearer '+token,initial,now+1000));
  assert.ok(!auth.hasValidSession('Bearer '+token,initial,now+auth.TTL_SECONDS*1000));
  const [body,sig]=token.split('.');
  const changed=(body[0]==='A'?'B':'A')+body.slice(1)+'.'+sig;
  assert.ok(!auth.hasValidSession('Bearer '+changed,initial,now));
  process.env.DOGJAMS_OWNER_PASSWORD='different test passphrase';
  assert.ok(!auth.hasValidSession('Bearer '+token,auth.config().key,now));
  process.env.DOGJAMS_OWNER_PASSWORD=password;
});

test('unlock attempts are limited per peer within the time window', async () => {
  const req={body:{password:'wrong'},socket:{remoteAddress:'192.0.2.28'}};
  for(let i=0;i<8;i++) assert.equal((await invoke(sessionHandler,req)).status,401);
  const r=await invoke(sessionHandler,req);
  assert.equal(r.status,429);
  assert.ok(Number(r.headers['Retry-After'])>0);
  assert.equal((await invoke(sessionHandler,{...req,socket:{remoteAddress:'192.0.2.29'}})).status,401);
});

test('unconfigured production fails closed', async ()=>{
  const k=process.env.DOGJAMS_SESSION_SECRET;
  delete process.env.DOGJAMS_SESSION_SECRET;
  for(const h of [sessionHandler,productHandler,aiHandler]) assert.equal((await invoke(h)).status,503);
  process.env.DOGJAMS_SESSION_SECRET=k;
});

test('unlock rejects oversized parsed or string bodies without doing auth work', async () => {
  for (const body of [{password:'x'.repeat(2600)}, JSON.stringify({password:'x'.repeat(2600)})]) {
    assert.equal((await invoke(sessionHandler,{body,socket:{remoteAddress:'192.0.2.38'}})).status,413);
  }
});
