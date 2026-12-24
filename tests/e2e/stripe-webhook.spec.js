// Runs the real edge function source (Playwright transpiles the TypeScript)
// with Deno, Supabase and the Stripe API replaced by small stand-ins. The
// point of most of these: Stripe only retries an event when the response
// isn't 2xx, so answering 200 after a failure means a customer who paid never
// gets Premium.
const { test, expect } = require('@playwright/test');
const Module = require('module');
const crypto = require('crypto');

const SECRET = 'whsec_test';
const USER = '11111111-1111-4111-8111-111111111111';
const LINKS = {
  plink_monthly: 'https://buy.stripe.com/4gMbJ3d8a2ei0tS8Me97G05',
  plink_annual: 'https://buy.stripe.com/00w4gBece8CGb8wbYq97G04',
  plink_lifetime: 'https://buy.stripe.com/5kQbJ35FI3imfoMgeG97G02',
  plink_other: 'https://buy.stripe.com/not-in-the-list',
};

let handler, env, profiles, dbError, stripeDown;

function fakeTable() {
  const q = { filters: [] };
  const matching = () => profiles.filter((p) => q.filters.every((f) => f(p)));
  const run = () => {
    if (dbError && !(dbError.onlyOn && dbError.onlyOn !== q.op)) return { data: null, error: dbError };
    if (q.op === 'upsert') {
      const row = profiles.find((p) => p.id === q.values.id);
      if (row) Object.assign(row, q.values); else profiles.push({ ...q.values });
      return { data: null, error: null };
    }
    if (q.op === 'update') { matching().forEach((p) => Object.assign(p, q.values)); return { data: null, error: null }; }
    return { data: q.single ? matching()[0] || null : matching(), error: null };
  };
  const b = {
    select: () => b,
    upsert: (values) => { q.op = 'upsert'; q.values = values; return b; },
    update: (values) => { q.op = 'update'; q.values = values; return b; },
    eq: (col, val) => { q.filters.push((p) => p[col] === val); return b; },
    maybeSingle: () => { q.single = true; return b; },
    then: (ok, fail) => Promise.resolve().then(run).then(ok, fail),
  };
  return b;
}

const realLoad = Module._load, realFetch = global.fetch, realError = console.error;
test.beforeAll(() => {
  global.Deno = { env: { get: (k) => env[k] }, serve: (fn) => { handler = fn; } };
  Module._load = function (request, ...rest) {
    if (request.startsWith('jsr:')) return { createClient: () => ({ from: fakeTable }) };
    return realLoad.call(this, request, ...rest);
  };
  env = {};
  require('../../supabase/functions/stripe-webhook/index.ts');
  Module._load = realLoad;
});
test.beforeEach(() => {
  env = { STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_SECRET_KEY: 'sk_test' };
  profiles = [{ id: USER, tier: 'free' }];
  dbError = null;
  stripeDown = false;
  global.fetch = async (url) => (stripeDown
    ? new Response('{}', { status: 503 })
    : Response.json({ url: LINKS[String(url).split('/').pop()] }));
  console.error = () => {};
});
test.afterEach(() => { global.fetch = realFetch; console.error = realError; });
test.afterAll(() => { delete global.Deno; });

const sign = (body, secret = SECRET, t = Math.floor(Date.now() / 1000)) =>
  ({ t, v1: crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex') });

async function send(type, object, { header, previous } = {}) {
  const body = JSON.stringify({ id: 'evt_1', type, data: { object, previous_attributes: previous } });
  const s = sign(body);
  const res = await handler(new Request('https://example.test/stripe-webhook', {
    method: 'POST', body, headers: { 'Stripe-Signature': header ? header(body) : `t=${s.t},v1=${s.v1}` },
  }));
  return res.status;
}
const paid = (plan, extra = {}) => ({
  id: 'cs_1', client_reference_id: USER, metadata: {}, payment_link: `plink_${plan}`,
  customer: 'cus_1', subscription: plan === 'lifetime' ? null : `sub_${plan}`, ...extra,
});

test.describe('stripe webhook', () => {
  for (const plan of ['monthly', 'annual', 'lifetime']) {
    test(`buying ${plan} turns on ${plan}`, async () => {
      expect(await send('checkout.session.completed', paid(plan))).toBe(200);
      expect(profiles[0]).toMatchObject({ tier: plan, stripe_customer_id: 'cus_1', stripe_subscription_id: plan === 'lifetime' ? null : `sub_${plan}` });
    });
  }

  test('a buyer with no profile row yet still gets their plan', async () => {
    profiles = [];
    expect(await send('checkout.session.completed', paid('annual'))).toBe(200);
    expect(profiles[0]).toMatchObject({ id: USER, tier: 'annual' });
  });

  test('if saving the plan fails, Stripe is told to retry, and the retry works', async () => {
    dbError = { code: '57P01', message: 'terminating connection' };
    expect(await send('checkout.session.completed', paid('monthly'))).toBe(500);
    dbError = null;
    expect(await send('checkout.session.completed', paid('monthly'))).toBe(200);
    expect(profiles[0].tier).toBe('monthly');
  });

  test('if the plan cannot be looked up, Stripe is told to retry', async () => {
    stripeDown = true;
    expect(await send('checkout.session.completed', paid('monthly'))).toBe(500);
    stripeDown = false;
    delete env.STRIPE_SECRET_KEY;
    expect(await send('checkout.session.completed', paid('monthly'))).toBe(500);
    env.STRIPE_SECRET_KEY = 'sk_test';
    expect(await send('checkout.session.completed', paid('other'))).toBe(500);
    expect(profiles[0].tier).toBe('free');
  });

  test('payments no retry could ever fix are accepted, so Stripe does not disable the endpoint', async () => {
    expect(await send('checkout.session.completed', paid('monthly', { client_reference_id: null }))).toBe(200);
    expect(await send('checkout.session.completed', paid('monthly', { client_reference_id: 'some-other-shop' }))).toBe(200);
    expect(await send('checkout.session.completed', paid('monthly', { payment_link: null }))).toBe(200);
    dbError = { onlyOn: 'upsert', code: '23503', message: 'violates foreign key constraint' }; // account deleted since
    expect(await send('checkout.session.completed', paid('monthly'))).toBe(200);
  });

  test('Lifetime is never replaced by a subscription, so ending one cannot remove it', async () => {
    await send('checkout.session.completed', paid('lifetime'));
    expect(await send('checkout.session.completed', paid('monthly'))).toBe(200);
    expect(profiles[0].tier).toBe('lifetime');
    await send('customer.subscription.deleted', { id: 'sub_monthly' });
    expect(profiles[0].tier).toBe('lifetime');
  });

  test('moving to another plan survives the old subscription ending', async () => {
    await send('checkout.session.completed', paid('monthly'));
    await send('checkout.session.completed', paid('annual'));
    await send('customer.subscription.deleted', { id: 'sub_monthly' });
    expect(profiles[0].tier).toBe('annual');
  });

  test('ending a subscription ends Premium, and is retried if that fails', async () => {
    await send('checkout.session.completed', paid('monthly'));
    dbError = { message: 'down' };
    expect(await send('customer.subscription.deleted', { id: 'sub_monthly' })).toBe(500);
    dbError = null;
    expect(await send('customer.subscription.deleted', { id: 'sub_monthly' })).toBe(200);
    expect(profiles[0].tier).toBe('free');
  });

  test('paying an overdue invoice turns Premium back on', async () => {
    const sub = (status) => ({ id: 'sub_annual', status, items: { data: [{ price: { recurring: { interval: 'year' } } }] } });
    await send('checkout.session.completed', paid('annual'));
    await send('customer.subscription.updated', sub('unpaid'), { previous: { status: 'past_due' } });
    expect(profiles[0].tier).toBe('free');
    expect(await send('customer.subscription.updated', sub('active'), { previous: { status: 'unpaid' } })).toBe(200);
    expect(profiles[0].tier).toBe('annual');
  });

  test('other changes to a subscription leave the plan alone', async () => {
    await send('checkout.session.completed', paid('annual'));
    await send('customer.subscription.deleted', { id: 'sub_annual' });
    await send('customer.subscription.updated', { id: 'sub_annual', status: 'active' }, { previous: { cancel_at_period_end: false } });
    expect(profiles[0].tier).toBe('free');
  });

  test('signatures: forged is refused; both are checked while the secret is being changed', async () => {
    const forged = (body) => { const s = sign(body, 'wrong'); return `t=${s.t},v1=${s.v1}`; };
    expect(await send('checkout.session.completed', paid('monthly'), { header: forged })).toBe(400);
    expect(await send('checkout.session.completed', paid('monthly'), { header: () => '' })).toBe(400);
    expect(profiles[0].tier).toBe('free');
    const both = (body) => { const s = sign(body); return `t=${s.t},v1=${s.v1},v1=${sign(body, 'whsec_new', s.t).v1}`; };
    expect(await send('checkout.session.completed', paid('monthly'), { header: both })).toBe(200);
    expect(profiles[0].tier).toBe('monthly');
  });
});
