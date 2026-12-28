'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { createNativeInput, normalizedToGlobal, screenshotPxToGlobal,
        globalToNormalized, parseCombo, permissionDiagnosis } = require('./native-input');

/* Fake helper: speaks the JSON-lines protocol, cursor lands where told
   (or not, when blocked=true — the v2.1.0 failure Mohamed hit). */
function fakeSpawn(blocked = false) {
  return () => {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.killed = false;
    proc.kill = () => { proc.killed = true; };
    let cursor = { x: 10, y: 10 };
    proc.stdin = { write(line) {
      const req = JSON.parse(line);
      let res = { id: req.id, ok: true };
      if (req.cmd === 'status')
        res = { ...res, accessibilityTrusted: !blocked, screenCapture: true, cursor };
      else if (req.cmd === 'move' || req.cmd === 'click') {
        if (!blocked) cursor = { x: req.x, y: req.y };
        const verified = Math.abs(cursor.x - req.x) <= 3 && Math.abs(cursor.y - req.y) <= 3;
        res = { ...res, ok: verified, verified, cursor,
                error: verified ? '' : 'input_blocked' };
      } else if (req.cmd === 'type') res = { ...res, chars: req.text.length };
      setImmediate(() => proc.stdout.emit('data', Buffer.from(JSON.stringify(res) + '\n')));
    } };
    return proc;
  };
}
const bounds = () => ({ x: 0, y: 0, width: 1512, height: 982 });

test('coordinates: normalized/screenshot-px -> global points, Retina + offset display', () => {
  assert.deepEqual(normalizedToGlobal(0.5, 0.5, bounds()), { x: 756, y: 491 });
  // Retina screenshot is 2x points; center px maps to same point
  assert.deepEqual(screenshotPxToGlobal(1512, 982, { width: 3024, height: 1964 }, bounds()),
                   { x: 756, y: 491 });
  // second display to the right: origin offset respected
  const ext = { x: 1512, y: -200, width: 1920, height: 1080 };
  assert.deepEqual(normalizedToGlobal(0, 0, ext), { x: 1512, y: -200 });
  assert.deepEqual(globalToNormalized(1512 + 960, -200 + 540, ext), { x: 0.5, y: 0.5 });
  // clamping
  assert.deepEqual(normalizedToGlobal(2, -1, bounds()), { x: 1512, y: 0 });
});

test('key combos parse to CGKeyCode + flags', () => {
  assert.deepEqual(parseCombo('enter'), { keyCode: 36, flags: 0 });
  assert.deepEqual(parseCombo('cmd+l'), { keyCode: 37, flags: 1 << 20 });
  assert.deepEqual(parseCombo('cmd+shift+s'), { keyCode: 1, flags: (1 << 20) | (1 << 17) });
  assert.equal(parseCombo('banana'), null);
  assert.equal(parseCombo(''), null);
});

test('permission diagnosis names exact missing permission + pane', () => {
  assert.equal(permissionDiagnosis({ accessibility: true, screenRecording: 'granted' }), null);
  const a = permissionDiagnosis({ accessibility: false, screenRecording: 'granted' });
  assert.equal(a.missing, 'accessibility'); assert.equal(a.pane, 'Privacy_Accessibility');
  const s = permissionDiagnosis({ accessibility: true, screenRecording: 'denied' });
  assert.equal(s.missing, 'screen'); assert.equal(s.pane, 'Privacy_ScreenCapture');
});

test('helper protocol: click verified by cursor readback; type/key/scroll', async () => {
  const input = createNativeInput({ spawn: fakeSpawn(false), binPath: '/fake', getBounds: bounds });
  const c = await input.click(0.5, 0.25);
  assert.equal(c.ok, true); assert.equal(c.verified, true);
  assert.deepEqual({ x: c.x, y: c.y }, { x: 756, y: 246 });
  assert.equal((await input.type('يا هلا')).ok, true);
  assert.equal((await input.key('cmd+l')).ok, true);
  assert.equal((await input.key('banana')).error, 'unsupported_key');
  assert.equal((await input.scroll('down', 3)).ok, true);
  const st = await input.status();
  assert.equal(st.accessibilityTrusted, true);
});

test('blocked input is reported honestly, never silently ok', async () => {
  const input = createNativeInput({ spawn: fakeSpawn(true), binPath: '/fake', getBounds: bounds });
  const c = await input.click(0.5, 0.5);
  assert.equal(c.ok, false); assert.equal(c.error, 'input_blocked');
  assert.equal(c.pane, 'Privacy_Accessibility');
  assert.match(c.detail, /Accessibility/);
  const m = await input.move(0.1, 0.1);
  assert.equal(m.ok, false); assert.equal(m.error, 'input_blocked');
});
