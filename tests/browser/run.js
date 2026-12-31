// run.js -- The storage in a headless browser: the real OPFS and the real IndexedDB, with
// reloads, a killed browser, two tabs and a small quota.
//
//   node --experimental-websocket run.js SITE [BROWSER_EXE]
//
// SITE is WORK/site of tests/wasm/run.sh. Windows; elsewhere name the browser.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { serve, launch, newProfile, removeProfile, until, sleep } = require('./browser.js');

const site = path.resolve(process.argv[2]);
const executable = process.argv[3] ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

// A flush of KIND is on the disk when this returns.
async function flushed(tab, kind) {
  assert.equal(await tab.op('flush'), kind === 'opfs' ? 'stored' : 'pending');
  const told = await until('the callback', async () => { const all = await tab.op('told'); return all.length > 0 && all; });
  assert.deepEqual(told, ['stored']);
}
const write = (tab, file, text) => tab.op('write', { via: 'open', file, text });
const read = (tab, file) => tab.op('read', { via: 'open', file });

const tests = {
  async 'write through each interface, flush, reload, read back'({ url, kind, browser }) {
    const tab = await browser.open(url);
    assert.equal(await tab.op('mount'), kind);
    await tab.op('write', { via: 'open', file: 'open.txt', text: 'open' });
    await tab.op('write', { via: 'append', file: 'open.txt', text: ' and append' });
    await tab.op('write', { via: 'pathlib', file: 'notes/today.txt', text: 'pathlib π' });
    await tab.op('write', { via: 'pathlib atomic', file: 'notes/atomic.txt', text: 'whole' });
    await tab.op('write', { via: 'open', file: 'app.toml', text: 'greeting = "Hello"' });
    await flushed(tab, kind);
    await tab.reload();
    assert.equal(await tab.op('mount'), kind);
    assert.equal(await read(tab, 'open.txt'), 'open and append');
    assert.equal(await tab.op('read', { via: 'pathlib', file: 'notes/today.txt' }), 'pathlib π');
    assert.equal(await tab.op('read', { via: 'pathlib', file: 'notes/atomic.txt' }), 'whole');
    assert.equal(await tab.op('read', { via: 'config', file: 'app.toml', key: 'greeting' }), 'Hello');
    await tab.close();
  },

  async 'with no flush, a reload finds the file too'({ url, browser }) {
    const tab = await browser.open(url);
    await tab.op('mount');
    await write(tab, 'automatic', 'yes');
    await sleep(100);
    await tab.reload();
    await tab.op('mount');
    assert.equal(await read(tab, 'automatic'), 'yes');
    await tab.close();
  },

  async 'the browser is killed right after a flush: nothing is lost'(run) {
    const { url, kind } = run;
    let tab = await run.browser.open(url);
    await tab.op('mount');
    await write(tab, 'crash', 'flushed');
    await flushed(tab, kind);
    await run.restart();
    tab = await run.browser.open(url);
    assert.equal(await tab.op('mount'), kind);
    assert.equal(await read(tab, 'crash'), 'flushed');
    await tab.close();
  },

  async 'two tabs: the second is refused, until the first is gone'({ url, kind, browser }) {
    const first = await browser.open(url);
    assert.equal(await first.op('mount'), kind);
    const second = await browser.open(url);
    assert.deepEqual(await second.op('mount'), { failed: 'STORAGE-IN-USE' });
    assert.equal(await second.op('mount', { continue: true }), 'memory');
    await write(second, 'not kept', 'second');
    assert.equal(await read(second, 'not kept'), 'second');
    await write(first, 'mine', 'first');
    await flushed(first, kind);
    await first.close();
    await second.reload();
    assert.equal(await second.op('mount'), kind);
    assert.equal(await read(second, 'mine'), 'first');
    assert.equal(await read(second, 'not kept'), null);
    await second.close();
  },

  async 'ten reloads in a row are never refused'({ url, kind, browser }) {
    const tab = await browser.open(url);
    for (let i = 0; i < 10; i++) {
      assert.equal(await tab.op('mount'), kind);
      await tab.reload();
    }
    await tab.close();
  },

  async 'clear, reload: the directory is empty'({ url, kind, browser }) {
    const tab = await browser.open(url);
    await tab.op('mount');
    await write(tab, 'secret', 'x');
    await flushed(tab, kind);
    await tab.op('clear');
    await until('the callback', async () => (await tab.op('told')).length > 0);
    await tab.reload();
    await tab.op('mount');
    assert.deepEqual(await tab.op('status'), { kind, files: 0, bytes: 0, unsaved: 0, failure: null });
    await tab.close();
  },

  async 'a small quota: storage-full, and room again after deleting'({ url, origin, kind, browser }) {
    const tab = await browser.open(url);
    await tab.quota(origin, 3_000_000); // before the first write: IndexedDB in Edge goes on with the old one for a while
    await tab.op('mount');
    await write(tab, 'kept', 'kept');
    await flushed(tab, kind);
    await tab.op('fill', { file: 'big', bytes: 8_000_000 });
    if (kind === 'opfs') {
      assert.deepEqual(await tab.op('flush'), { failed: 'STORAGE-FULL' });
    } else {
      assert.equal(await tab.op('flush'), 'pending');
      const told = await until('the callback', async () => { const all = await tab.op('told'); return all.length > 0 && all; });
      assert.deepEqual(told, ['STORAGE-FULL']);
    }
    assert.match((await tab.op('status')).failure, /^QuotaExceededError/);
    await tab.op('delete', { file: 'big' });
    await write(tab, 'after', 'room');
    await flushed(tab, kind);
    await tab.reload();
    await tab.op('mount');
    assert.deepEqual([await read(tab, 'kept'), await read(tab, 'after'), await read(tab, 'big')], ['kept', 'room', null]);
    await tab.close();
  },
};

(async () => {
  const { server, origin } = await serve(site);
  let failed = 0;
  let total = 0;
  for (const kind of ['opfs', 'idbfs']) {
    for (const [name, test] of Object.entries(tests)) {
      const profile = newProfile();
      const run = { kind, origin, url: `${origin}/?kind=${kind}`, browser: await launch(executable, profile) };
      run.restart = async () => { run.browser.kill(); await sleep(500); run.browser = await launch(executable, profile); };
      if (total++ === 0) console.log(run.browser.version);
      try {
        await test(run);
        console.log(`ok   ${kind}: ${name}`);
      } catch (error) {
        failed++;
        console.log(`FAIL ${kind}: ${name}\n${error.stack}`);
      } finally {
        run.browser.kill();
        await removeProfile(profile);
      }
    }
  }
  server.close();
  console.log(`${total - failed} of ${total} tests passed.`);
  process.exit(failed ? 1 : 0);
})();
