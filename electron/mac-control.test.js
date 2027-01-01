'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createMacControl } = require('./mac-control');

function make(over = {}) {
  const calls = [];
  const deps = {
    run: async (cmd, args) => { calls.push(['run', cmd, args]); return { ok: true, out: '' }; },
    osa: async (script) => { calls.push(['osa', script]);
      return { ok: true, out: script.includes('output volume') ? '40' : '' }; },
    shell: { openExternal: async u => calls.push(['ext', u]), openPath: async () => '' },
    clipboard: { _t: '', readText() { return this._t; }, writeText(t) { this._t = t; } },
    openskyBridge: {
      runTask: async (t) => { calls.push(['bridge_task', t]);
        return { ok: true, done: true, status: 'done', summary: 'done' }; },
      stop: async () => { calls.push(['bridge_stop']); return { ok: true, stopped: true }; },
      isRunning: () => false,
    },
    confirm: async () => over.confirm !== false,
    overlay: { show: l => calls.push(['overlay_show', l]), hide: () => calls.push(['overlay_hide']),
               highlight: (x, y) => calls.push(['highlight', x, y]) },
    auditPath: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mv-')), 'audit.log'),
    homeDir: '/Users/mohamed',
    playMusic: async (q, p) => ({ ok: true, verified: true, track: q, platform: p }),
    musicControl: async () => ({ ok: true }),
    screenSize: () => ({ width: 1000, height: 800 }),
    ...over.deps,
  };
  return { mc: createMacControl(deps), calls, deps };
}

test('open_app direct + audit written', async () => {
  const { mc, calls, deps } = make();
  const r = await mc.execute('open_app', { app: 'Notes' });
  assert.equal(r.ok, true);
  assert.deepEqual(calls[0], ['run', 'open', ['-a', 'Notes']]);
  assert.match(fs.readFileSync(deps.auditPath, 'utf8'), /open_app/);
});

test('write_note exact Arabic text into real Notes', async () => {
  const { mc, calls } = make();
  const r = await mc.execute('write_note', { text: 'يا هلا يا محمد' });
  assert.equal(r.ok, true);
  assert.match(calls[0][1], /يا هلا يا محمد/);
});

test('password typing refused; sensitive screen task needs confirm', async () => {
  const { mc } = make();
  assert.equal((await mc.execute('type_text', { text: 'password is 1234' })).error, 'password_refused');
  const no = make({ deps: { openskyBridge: {
    runTask: async () => ({ ok: false, status: 'notice',
      needs_approval: true, summary: 'approve?' }),
    stop: async () => ({ ok: true }), isRunning: () => false } } });
  const r = await no.mc.execute('control_screen',
    { text: 'send the email and delete the file' });
  assert.equal(r.needs_approval, true,
    'bridge surfaces Opensky review, never approves it');
});

test('control_screen goes to Opensky bridge, stop reaches bridge, no key anywhere', async () => {
  const { mc, calls, deps } = make();
  const r = await mc.execute('control_screen',
    { text: 'Open Calendar and create event tomorrow 10am. Success: event visible.' });
  assert.equal(r.ok, true); assert.equal(r.done, true);
  assert.ok(calls.some(c => c[0] === 'bridge_task'));
  assert.ok(!fs.readFileSync(deps.auditPath, 'utf8').includes('api_key'));
  const s = await mc.execute('stop_control', {});
  assert.equal(s.stopped, true);
  assert.ok(calls.some(c => c[0] === 'bridge_stop'));
});

test('no bridge wired is honest, nothing runs', async () => {
  const { mc } = make({ deps: { openskyBridge: null } });
  const r = await mc.execute('control_screen', { text: 'click the button' });
  assert.equal(r.error, 'opensky_bridge_unavailable');
  assert.match(r.detail, /Opensky/);
});

test('volume verified by read-back; click_point normalized; key combo', async () => {
  const { mc, calls } = make();
  assert.equal((await mc.execute('set_volume', { value: 40 })).verified, true);
  const c = await mc.execute('click_point', { value: 0.5, extra: 0.25 });
  assert.deepEqual([c.x, c.y], [500, 200]);
  assert.equal((await mc.execute('key_press', { text: 'cmd+s' })).ok, true);
  assert.ok(calls.some(x => x[0] === 'highlight'));
});

test('unknown action + bad url rejected', async () => {
  const { mc } = make();
  assert.equal((await mc.execute('rm_rf', {})).error, 'unknown_action');
  assert.equal((await mc.execute('open_url', { text: 'file:///etc/passwd' })).error, 'bad_url');
});

test('control_screen refused while bridge busy; direct actions unaffected', async () => {
  const { mc, calls } = make({ deps: { openskyBridge: {
    runTask: async () => ({ ok: true }), stop: async () => ({ ok: true }),
    isRunning: () => true } } });
  const r = await mc.execute('control_screen', { text: 'افتحي المتصفح ودوسي' });
  assert.equal(r.error, 'already_controlling');
  assert.equal((await mc.execute('open_app', { app: 'Notes' })).ok, true);
});

/* ---- review fixes 2027-01-01: H1c ---- */
test('H1c stop_control propagates unconfirmed stop, never ok:true', async () => {
  let releaseTask;
  const { mc } = make({ deps: { openskyBridge: {
    runTask: () => new Promise(r => { releaseTask = () =>
      r({ ok: true, done: true, status: 'done', summary: 'finished' }); }),
    stop: async () => ({ ok: false, stopped: false,
      error: 'stop_unconfirmed',
      detail: 'ما قدرتش أأكد الوقف، بص على الشاشة واقفل Opensky لو لسه بيتحرك.' }),
    isRunning: () => false } } });
  const p = mc.execute('control_screen', { text: 'مهمة طويلة' });
  await new Promise(r => setTimeout(r, 20));
  const s = await mc.execute('stop_control', {});
  assert.equal(s.ok, false);
  assert.equal(s.stopped, false);
  assert.match(s.detail, /ما قدرتش أأكد الوقف/);
  assert.equal(mc.isControlling(), true,
    'still controlling until a confirmed stop / real end');
  releaseTask();
  const r = await p;
  assert.equal(r.status, 'done', 'real outcome not masked as stopped');
  assert.equal(mc.isControlling(), false);
});

test('H1c confirmed stop_control still ok and clears controlling', async () => {
  const { mc } = make();
  const s = await mc.execute('stop_control', {});
  assert.equal(s.ok, true); assert.equal(s.stopped, true);
  assert.equal(mc.isControlling(), false);
});
