// browser.js -- A static server on 127.0.0.1 and a headless Chromium browser with a profile
// of its own, driven over the DevTools protocol. For run.js.
'use strict';
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, test, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) {
    const value = await test();
    if (value) return value;
  }
  throw new Error(`waited in vain for ${what}`);
}

function serve(site) {
  const server = http.createServer((request, response) => {
    const name = path.basename(new URL(request.url, 'http://x').pathname) || 'index.html';
    const file = path.join(site, name);
    if (!fs.existsSync(file)) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(fs.readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}` })));
}

const newProfile = () => fs.mkdtempSync(path.join(os.tmpdir(), 'web-worker-storage-'));
async function removeProfile(profile) {
  await until('the browser to leave its profile', () => {
    try { fs.rmSync(profile, { recursive: true, force: true }); return true; } catch { return false; }
  });
}

async function launch(executable, profile) {
  const port = 9300 + Math.floor(Math.random() * 600);
  const child = spawn(executable, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
  const version = await until('the browser', async () => {
    try { return await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch { return null; }
  });
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const waiting = new Map();
  let next = 0;
  socket.onmessage = ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    if (!waiting.has(id)) return;
    const [resolve, reject] = waiting.get(id);
    waiting.delete(id);
    if (error) reject(new Error(error.message)); else resolve(result);
  };
  const send = (method, params = {}, sessionId = undefined) => new Promise((resolve, reject) => {
    waiting.set(++next, [resolve, reject]);
    socket.send(JSON.stringify({ id: next, method, params, sessionId }));
  });

  // A tab at URL, once its page has loaded.
  async function open(url) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const evaluate = async (expression) => {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    };
    const loaded = () => until('the page', async () => {
      try { return await evaluate("typeof ask === 'function' && !window.leaving"); } catch { return false; }
    });
    const ask = (request) => evaluate(`ask(${JSON.stringify(request)})`);
    await send('Page.navigate', { url }, sessionId);
    await loaded();
    return {
      ask,
      // The value of an operation, or { failed: the condition's name }.
      op: async (op, args) => {
        const answer = await ask({ op, args });
        return answer.ok ? answer.value : { failed: answer.error.name };
      },
      reload: async () => { await evaluate('window.leaving = true'); await send('Page.reload', {}, sessionId); await loaded(); },
      close: () => send('Target.closeTarget', { targetId }),
      quota: (origin, quotaSize) => send('Storage.overrideQuotaForOrigin', { origin, quotaSize }, sessionId),
    };
  }

  // End the browser and what it started, at once, as a crash does.
  function kill() {
    try { execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { child.kill('SIGKILL'); }
    socket.close();
  }
  return { version: version.Browser, open, kill };
}

module.exports = { serve, launch, newProfile, removeProfile, until, sleep };
