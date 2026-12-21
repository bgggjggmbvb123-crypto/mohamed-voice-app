'use strict';
/* Freefall local control client.
   Talks to the running Freefall app's brain over its owner-only unix
   socket (~/.freefall/control-8765.sock, dir mode 0700). One JSON line
   per request: {op, ...args} -> {value} | {error} | {offline:true}.
   Ops used: run_task, task_status, tasks, stop. Mode is always
   "background" here: Drive needs explicit consent inside Freefall and
   this bridge never asks for it, and Freefall's own confirmations
   (send/delete/pay/password) stay in force. */
const net = require('net');
const os = require('os');
const path = require('path');

function socketPath() {
  return process.env.FREEFALL_CONTROL_SOCK ||
    path.join(os.homedir(), '.freefall', 'control-8765.sock');
}

function call(op, args = {}, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let buf = '';
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; try { sock.destroy(); } catch (e) {} resolve(v); } };
    const sock = net.createConnection(socketPath());
    sock.setTimeout(timeoutMs);
    sock.on('timeout', () => done({ ok: false, error: 'freefall_timeout' }));
    sock.on('error', (e) => done({
      ok: false,
      offline: e && (e.code === 'ENOENT' || e.code === 'ECONNREFUSED'),
      error: e && e.code === 'ENOENT' ? 'freefall_not_running' : String((e && e.message) || e),
    }));
    sock.on('connect', () => sock.write(JSON.stringify({ op, ...args }) + '\n'));
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      let res;
      try { res = JSON.parse(buf.slice(0, nl)); } catch (e) { return done({ ok: false, error: 'freefall_bad_reply' }); }
      if (res && res.offline) return done({ ok: false, offline: true, error: 'freefall_app_not_open' });
      if (res && res.error) return done({ ok: false, error: String(res.error) });
      return done({ ok: true, value: res ? res.value : null });
    });
    sock.on('end', () => done({ ok: false, error: 'freefall_closed' }));
  });
}

async function check() {
  const r = await call('tasks', {}, 4000);
  if (!r.ok) return { ok: false, offline: !!r.offline, error: r.error };
  const tasks = Array.isArray(r.value) ? r.value : [];
  return { ok: true, running: tasks.filter((t) => t && !t.outcome).length, tasks: tasks.length };
}

async function runTask(text) {
  const clean = String(text || '').trim().slice(0, 2000);
  if (!clean) return { ok: false, error: 'empty_task' };
  const r = await call('run_task', { text: clean, mode: 'background' }, 10000);
  if (!r.ok) return r;
  const v = r.value || {};
  const id = v.task_id != null ? v.task_id : v.id;
  return { ok: true, task_id: id, state: v.state || 'started', raw: v };
}

async function taskStatus(id) {
  const r = await call('task_status', { id }, 6000);
  if (!r.ok) return r;
  return { ok: true, ...(r.value || {}) };
}

async function stop() {
  const r = await call('stop', {}, 6000);
  if (!r.ok) return r;
  return { ok: true, ...(r.value || {}) };
}

/* Poll until the task ends or the budget runs out. Outcome null means
   still running; "needs_input" means Freefall ended on a question. */
async function waitForTask(id, { budgetMs = 180000, pollMs = 2000, sleep } = {}) {
  const nap = sleep || ((ms) => new Promise((res) => setTimeout(res, ms)));
  const deadline = Date.now() + budgetMs;
  let last = null;
  while (Date.now() <= deadline) {
    last = await taskStatus(id);
    if (!last.ok) return last;
    if (last.outcome) return { ok: true, done: true, ...last };
    await nap(pollMs);
  }
  return { ok: true, done: false, timeout: true, ...(last || {}) };
}

module.exports = { socketPath, call, check, runTask, taskStatus, stop, waitForTask };
