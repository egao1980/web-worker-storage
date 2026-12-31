// run.js -- The Lisp half and the JavaScript half together, on Miser's VM for a web worker
// under Node.js. Node.js has no OPFS and no IndexedDB: the disk is tests/js/fake-opfs.js.
//
//   node run.js SITE WORLD.mir...
//
// world.lisp has the operations these tests call; run.sh builds the worlds and the site.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Disk, install } = require('../js/fake-opfs.js');

const [site, ...worlds] = process.argv.slice(2).map((name) => path.resolve(name));
const createMiser = require(path.join(site, 'miser-worker.js'));

// A new worker on DISK. OP calls an operation and returns its value, or { failed: name }.
async function worker(disk, world) {
  disk.release();
  install(disk);
  for (const name of ['js-bridge.js', 'web-worker.js', 'web-worker-storage.js']) {
    const file = path.join(site, name);
    delete require.cache[file];
    require(file);
  }
  const miser = await createMiser({ hostFunctions: jsBridge.hostFunctions });
  await webWorkerStorage.prepare({ wait: 20 });
  webWorkerStorage.attach(miser.FS);
  miser.boot(fs.readFileSync(world));
  miser.call('storage-world:start', '');
  const op = (name, args) => {
    const answer = JSON.parse(miser.call('storage-world:entry', JSON.stringify({ kind: 'call', id: 1, op: name, args })));
    return answer.ok ? answer.value : { failed: answer.error.name, message: answer.error.message };
  };
  return op;
}

const tests = {
  async 'what each file interface writes is there after a reload'(disk, world) {
    let op = await worker(disk, world);
    assert.deepEqual(op('missing'), []);
    assert.equal(op('mount'), 'opfs');
    op('write', { via: 'open', file: 'open.txt', text: 'open' });
    op('write', { via: 'append', file: 'open.txt', text: ' and append' });
    op('write', { via: 'pathlib', file: 'notes/today.txt', text: 'pathlib π' });
    op('write', { via: 'pathlib atomic', file: 'notes/atomic.txt', text: 'whole' });
    op('write', { via: 'open', file: 'app.toml', text: 'greeting = "Hello"' });
    assert.equal(op('flush'), 'stored');
    assert.deepEqual(op('told'), ['stored']);
    op = await worker(disk, world);
    assert.equal(op('mount'), 'opfs');
    assert.equal(op('read', { via: 'open', file: 'open.txt' }), 'open and append');
    assert.equal(op('read', { via: 'pathlib', file: 'notes/today.txt' }), 'pathlib π');
    assert.equal(op('read', { via: 'pathlib', file: 'notes/atomic.txt' }), 'whole');
    assert.equal(op('read', { via: 'config', file: 'app.toml', key: 'greeting' }), 'Hello');
    assert.deepEqual(op('status'), { kind: 'opfs', files: 4, bytes: 48, unsaved: 0, failure: null });
  },

  async 'a full quota is STORAGE-FULL, and continue goes on'(disk, world) {
    const op = await worker(disk, world);
    op('mount');
    op('write', { via: 'open', file: 'a', text: 'kept' });
    op('flush');
    disk.quota = 5000;
    op('fill', { file: 'big', bytes: 9000 });
    assert.equal(op('flush').failed, 'STORAGE-FULL');
    assert.equal(op('flush', { continue: true }), 'unsaved');
    assert.equal(op('status').unsaved, 1);
    op('delete', { file: 'big' });
    assert.equal(op('flush'), 'stored');
  },

  async 'no storage: STORAGE-IN-USE, and continue is memory'(disk, world) {
    const op = await worker(disk, world);
    op('mount');
    const release = disk.release;
    disk.release = () => {}; // the first worker goes on
    const second = await worker(disk, world);
    disk.release = release;
    assert.equal(second('mount').failed, 'STORAGE-IN-USE');
    assert.equal(second('mount', { continue: true }), 'memory');
    second('write', { via: 'open', file: 'note', text: 'here' });
    assert.equal(second('read', { via: 'open', file: 'note' }), 'here');
    assert.equal(second('flush'), 'memory');
  },

  async 'clear, and what is not mounted'(disk, world) {
    let op = await worker(disk, world);
    assert.equal(op('flush').failed, 'STORAGE-UNAVAILABLE');
    op('mount');
    op('write', { via: 'open', file: 'secret', text: 'x' });
    op('flush');
    assert.equal(op('clear'), 'stored');
    assert.equal(disk.used(), 0);
    op = await worker(disk, world);
    op('mount');
    assert.equal(op('read', { via: 'open', file: 'secret' }), null);
  },
};

(async () => {
  let failed = 0;
  console.error = () => {};
  for (const world of worlds) {
    console.log(path.basename(world));
    for (const [name, test] of Object.entries(tests)) {
      try {
        await test(new Disk(), world);
        console.log(`ok   ${name}`);
      } catch (error) {
        failed++;
        console.log(`FAIL ${name}\n${error.stack}`);
      }
    }
  }
  const total = worlds.length * Object.keys(tests).length;
  console.log(`${total - failed} of ${total} tests passed.`);
  process.exitCode = failed || !worlds.length ? 1 : 0;
})();
