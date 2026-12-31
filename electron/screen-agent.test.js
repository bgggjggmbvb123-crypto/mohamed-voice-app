'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createScreenAgent, parseAction } = require('./screen-agent');

function make(decisions, over = {}) {
  const calls = [];
  let i = 0;
  const agent = createScreenAgent({
    capture: async () => ({ ok: true, mime: 'image/jpeg', base64: 'x' }),
    vision: async () => decisions[Math.min(i++, decisions.length - 1)],
    input: {
      click: async (x, y) => { calls.push(['click', x, y]); return { ok: true }; },
      type: async t => { calls.push(['type', t]); return { ok: true }; },
      key: async c => { calls.push(['key', c]); return { ok: true }; },
      scroll: async (d, a) => { calls.push(['scroll', d, a]); return { ok: true }; },
    },
    overlay: { show: l => calls.push(['show', l]), hide: () => calls.push(['hide']),
               highlight: (x, y, l) => calls.push(['ring', x, y, l]) },
    confirm: async () => over.confirm !== false,
    sleep: async () => {},
    ...over.deps,
  });
  return { agent, calls };
}

test('loop: click with ring first, type, key, model-claimed done', async () => {
  const { agent, calls } = make([
    { action: 'click', x: 500, y: 250, label: 'خانة البحث' },
    { action: 'type', text: 'يا هلا' },
    { action: 'key', combo: 'enter' },
    { action: 'done', summary: 'كتبت وبعت البحث' },
  ]);
  const r = await agent.run('ابحثي عن يا هلا', 'key');
  assert.equal(r.ok, true); assert.equal(r.done, true);
  assert.equal(r.verified, false); assert.equal(r.model_claimed, true);
  const ring = calls.findIndex(c => c[0] === 'ring');
  const click = calls.findIndex(c => c[0] === 'click');
  assert.ok(ring >= 0 && ring < click, 'ring lands before click');
  assert.deepEqual(calls[click].slice(1), [0.5, 0.25]);
  assert.ok(calls.some(c => c[0] === 'type' && c[1] === 'يا هلا'));
  assert.ok(calls.some(c => c[0] === 'hide'));
});

test('sensitive click needs his confirmation; refused = no click', async () => {
  const { agent, calls } = make(
    [{ action: 'click', x: 900, y: 900, label: 'زرار إرسال' }], { confirm: false });
  const r = await agent.run('ابعت الإيميل', 'key');
  assert.equal(r.error, 'not_confirmed');
  assert.equal(calls.filter(c => c[0] === 'click').length, 0);
});

test('password typing refused; ask passes question through', async () => {
  const a = make([{ action: 'type', text: 'password: 1234' }]);
  assert.equal((await a.agent.run('سجلي دخول', 'k')).error, 'password_refused');
  const b = make([{ action: 'ask', question: 'محتاجة تسجيل دخول منك' }]);
  const r = await b.agent.run('افتحي حسابي', 'k');
  assert.equal(r.needs_input, true); assert.match(r.question, /تسجيل دخول/);
});

test('stop is instant mid-loop; screenshot failure honest', async () => {
  let agent;
  const made = make([{ action: 'wait', ms: 3000 }, { action: 'done', summary: 'x' }],
    { deps: { sleep: async () => { agent.stop(); } } });
  agent = made.agent;
  const r = await agent.run('استني', 'k');
  assert.equal(r.stopped, true);
  const noShot = make([{ action: 'done', summary: 'x' }],
    { deps: { capture: async () => ({ ok: false, error: 'no permission' }) } });
  const r2 = await noShot.agent.run('اعملي حاجة', 'k');
  assert.equal(r2.error, 'screenshot_failed'); assert.match(r2.alternative, /Screen Recording/);
});

test('stuck loop asks instead of spinning; parseAction robust', async () => {
  const { agent } = make([{ action: 'click', x: 100, y: 100, label: 'زرار' }]);
  const r = await agent.run('دوسي الزرار', 'k');
  assert.equal(r.needs_input, true);
  assert.deepEqual(parseAction('```json\n{"action":"done","summary":"تم"}\n```'),
                   { action: 'done', summary: 'تم' });
  assert.equal(parseAction('no json here'), null);
});

test('blocked input stops honestly with pane, no silent loop', async () => {
  const { agent } = make(
    [{ action: 'click', x: 500, y: 500, label: 'زرار' }],
    { deps: { input: {
      click: async () => ({ ok: false, error: 'input_blocked', pane: 'Privacy_Accessibility',
                            detail: 'الدوسة ما وصلتش' }),
      type: async () => ({ ok: true }), key: async () => ({ ok: true }),
      scroll: async () => ({ ok: true }) } } });
  const r = await agent.run('دوسي الزرار', 'k');
  assert.equal(r.ok, false); assert.equal(r.error, 'input_blocked');
  assert.equal(r.pane, 'Privacy_Accessibility'); assert.equal(r.steps, 1);
});
