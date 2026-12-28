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
    freefall: {
      check: async () => ({ ok: true, running: 0 }),
      runTask: async t => { calls.push(['ff_run', t]); return { ok: true, task_id: 7 }; },
      waitForTask: async () => ({ ok: true, done: true, outcome: 'completed', summary: 'done' }),
      stop: async () => { calls.push(['ff_stop']); return { ok: true }; },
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
  const no = make({ confirm: false });
  const r = await no.mc.execute('control_screen', { text: 'send the email and delete the file' });
  assert.equal(r.error, 'not_confirmed');
  assert.equal(no.calls.filter(c => c[0] === 'ff_run').length, 0);
});

test('control_screen runs Freefall with overlay, stop works', async () => {
  const { mc, calls } = make();
  const r = await mc.execute('control_screen', { text: 'Open Calendar and create event tomorrow 10am. Success: event visible.' });
  assert.equal(r.ok, true); assert.equal(r.done, true);
  assert.ok(calls.some(c => c[0] === 'overlay_show'));
  assert.ok(calls.some(c => c[0] === 'overlay_hide'));
  const s = await mc.execute('stop_control', {});
  assert.equal(s.stopped, true);
  assert.ok(calls.some(c => c[0] === 'ff_stop'));
});

test('freefall offline is honest with alternative', async () => {
  const { mc } = make({ deps: { freefall: { check: async () => ({ ok: false }),
    runTask: async () => ({}), waitForTask: async () => ({}), stop: async () => ({}) } } });
  const r = await mc.execute('control_screen', { text: 'click the button' });
  assert.equal(r.error, 'freefall_not_running');
  assert.match(r.alternative, /direct/);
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
