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
    screenAgent: {
      run: async (t, key) => { calls.push(['agent_run', t, !!key]);
        return { ok: true, done: true, verified: true, summary: 'done' }; },
      stop: () => { calls.push(['agent_stop']); return { ok: true }; },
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
  const no = make({ deps: { screenAgent: {
    run: async () => ({ ok: false, error: 'not_confirmed' }),
    stop: () => ({ ok: true }), isRunning: () => false } } });
  const r = await no.mc.execute('control_screen',
    { text: 'send the email and delete the file', api_key: 'k' });
  assert.equal(r.error, 'not_confirmed');
});

test('control_screen runs HER OWN agent (no Freefall), stop works, key never audited', async () => {
  const { mc, calls, deps } = make();
  const r = await mc.execute('control_screen',
    { text: 'Open Calendar and create event tomorrow 10am. Success: event visible.', api_key: 'SECRETKEY' });
  assert.equal(r.ok, true); assert.equal(r.done, true);
  assert.ok(calls.some(c => c[0] === 'agent_run' && c[2] === true));
  assert.ok(!fs.readFileSync(deps.auditPath, 'utf8').includes('SECRETKEY'));
  const s = await mc.execute('stop_control', {});
  assert.equal(s.stopped, true);
  assert.ok(calls.some(c => c[0] === 'agent_stop'));
});

test('no api key is honest, agent never runs', async () => {
  const { mc, calls } = make();
  const r = await mc.execute('control_screen', { text: 'click the button' });
  assert.equal(r.error, 'no_api_key');
  assert.equal(calls.filter(c => c[0] === 'agent_run').length, 0);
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

test('control preflight: missing Accessibility opens exact pane, agent never runs', async () => {
  const opened = [];
  const { mc, calls } = make({ deps: {
    permissions: () => ({ accessibility: false, screenRecording: 'granted' }),
    openPermission: w => opened.push(w),
  } });
  const r = await mc.execute('control_screen', { text: 'افتحي المتصفح ودوسي', api_key: 'k' });
  assert.equal(r.error, 'permission_missing_accessibility');
  assert.deepEqual(opened, ['accessibility']);
  assert.ok(!calls.some(c => c[0] === 'agent_run'));
  const noScreen = make({ deps: {
    permissions: () => ({ accessibility: true, screenRecording: 'denied' }),
    openPermission: w => opened.push(w),
  } });
  const r2 = await noScreen.mc.execute('control_screen', { text: 'x', api_key: 'k' });
  assert.equal(r2.error, 'permission_missing_screen');
});
