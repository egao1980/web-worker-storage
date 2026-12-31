// run.js -- Tests of js/web-worker-storage.js under Node.js: the in-memory file system of
// Miser's VM for a web worker, no Lisp, a fake OPFS.
//
//   node run.js miser-worker.js js-bridge.js
'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { Disk, install } = require('./fake-opfs.js');

const [vm, bridgeFile] = process.argv.slice(2).map((name) => path.resolve(name));
const createMiser = require(vm);
const storageFile = path.join(__dirname, '../../js/web-worker-storage.js');
const later = () => new Promise((resolve) => setTimeout(resolve, 0));

// A new worker on DISK, with the store mounted at /data.
async function worker(disk, { mount = '/data', kind = 'opfs', prepare = { wait: 30 } } = {}) {
  install(disk);
  for (const file of [bridgeFile, storageFile]) { delete require.cache[file]; require(file); }
  const { FS } = await createMiser();
  const storage = globalThis.webWorkerStorage;
  storage.attach(FS);
  const prepared = await storage.prepare(prepare);
  return { FS, storage, prepared, mounted: mount && storage.mount({ mount, kind }) };
}
async function reload(disk, options) {
  disk.release();
  return worker(disk, options);
}
const text = (FS, file) => FS.readFile(file, { encoding: 'utf8' });
const names = (FS, directory) => FS.readdir(directory).filter((name) => !name.startsWith('.')).sort();

const tests = {
  async 'files, directories and links come back, with their modes and times'(disk) {
    const { FS, storage, mounted } = await worker(disk);
    assert.deepEqual(mounted, { kind: 'opfs', files: 0, bytes: 0 });
    FS.mkdirTree('/data/a/b');
    FS.mkdir('/data/empty');
    FS.writeFile('/data/a/b/π.txt', 'pi is π');
    FS.writeFile('/data/zero', '');
    FS.writeFile('/data/bytes', Uint8Array.from({ length: 256 }, (_, i) => i));
    FS.symlink('a/b/π.txt', '/data/link');
    FS.chmod('/data/zero', 0o400);
    FS.utime('/data/bytes', 1e12, 1e12);
    assert.equal(storage.flush(), 7);
    const { FS: again, mounted: found } = await reload(disk);
    assert.deepEqual(found, { kind: 'opfs', files: 3, bytes: 264 });
    assert.deepEqual(names(again, '/data'), ['a', 'bytes', 'empty', 'link', 'zero']);
    assert.equal(text(again, '/data/link'), 'pi is π');
    assert.equal(again.readlink('/data/link'), 'a/b/π.txt');
    assert.deepEqual([...again.readFile('/data/bytes')].slice(250), [250, 251, 252, 253, 254, 255]);
    assert.equal(again.stat('/data/bytes').mtime.getTime(), 1e12);
    assert.equal(again.stat('/data/zero').mode & 0o777, 0o400);
  },

  async 'a flush writes what changed, and nothing when nothing did'(disk) {
    const { FS, storage } = await worker(disk);
    FS.writeFile('/data/big', new Uint8Array(500_000));
    FS.writeFile('/data/small', 'one');
    storage.flush();
    disk.written = 0;
    assert.equal(storage.flush(), 0);
    assert.equal(disk.written, 0);
    FS.writeFile('/data/small', 'two'); // same size, very likely in the same millisecond
    assert.equal(storage.flush(), 1);
    assert.ok(disk.written < 400, `${disk.written} bytes`);
    text(FS, '/data/small');
    assert.equal(storage.flush(), 0);
    const { FS: again } = await reload(disk);
    assert.equal(text(again, '/data/small'), 'two');
    assert.equal(again.stat('/data/big').size, 500_000);
  },

  async 'every way to change the directory is seen'(disk) {
    let { FS, storage } = await worker(disk);
    FS.mkdirTree('/data/old/in');
    for (const name of ['old/in/f', 'gone', 'cut', 'target', 'moved', 'appended']) FS.writeFile(`/data/${name}`, name);
    storage.flush();
    ({ FS, storage } = await reload(disk)); // the files that came from the store are watched too
    const step = (count, change) => { change(); assert.equal(storage.flush(), count); };
    step(6, () => FS.rename('/data/old', '/data/new')); // three paths gone, three new
    step(1, () => FS.unlink('/data/gone'));
    step(1, () => FS.truncate('/data/cut', 1));
    step(2, () => FS.rename('/data/moved', '/data/target')); // over a file
    step(1, () => { const s = FS.open('/data/appended', 'a'); FS.write(s, new Uint8Array([33]), 0, 1); FS.close(s); });
    step(1, () => FS.mkdir('/data/d'));
    step(1, () => FS.rmdir('/data/d'));
    step(1, () => FS.chmod('/data/cut', 0o600));
    ({ FS } = await reload(disk));
    assert.deepEqual(names(FS, '/data'), ['appended', 'cut', 'new', 'target']);
    assert.deepEqual(['new/in/f', 'cut', 'target', 'appended'].map((name) => text(FS, `/data/${name}`)),
                     ['old/in/f', 'c', 'moved', 'appended!']);
  },

  async 'what nobody flushed is flushed when the call has returned'(disk) {
    const { FS } = await worker(disk);
    FS.writeFile('/data/note', 'kept');
    assert.equal(disk.used(), 0);
    await later();
    assert.ok(disk.used() > 0);
    assert.equal(text((await reload(disk)).FS, '/data/note'), 'kept');
  },

  async 'a crash anywhere in a flush leaves the flush before it'(disk) {
    const { FS, storage } = await worker(disk);
    FS.writeFile('/data/a', 'first');
    storage.flush();
    const before = disk.slot('a').bytes.length;
    FS.writeFile('/data/a', 'second');
    FS.writeFile('/data/b', 'second');
    storage.flush();
    const whole = disk.slot('a').bytes;
    for (let cut = before; cut <= whole.length; cut += cut < whole.length - 1 ? 7 : 1) {
      disk.slot('a').bytes = whole.slice(0, cut);
      const { FS: again } = await reload(disk);
      const expected = cut === whole.length ? ['second', ['a', 'b']] : ['first', ['a']];
      assert.deepEqual([text(again, '/data/a'), names(again, '/data')], expected, `cut at ${cut} of ${whole.length}`);
      again.writeFile('/data/c', 'after'); // the log goes on where the last whole batch ends
      globalThis.webWorkerStorage.flush();
      assert.equal(text((await reload(disk)).FS, '/data/c'), 'after');
    }
    disk.slot('a').bytes = whole.with(whole.length - 1, 0); // a wrong byte
    assert.equal(text((await reload(disk)).FS, '/data/a'), 'first');
  },

  async 'the log stays short, and a crash while it moves loses nothing'(disk) {
    const { FS, storage } = await worker(disk);
    let old = null;
    for (let i = 0; i < 40; i++) {
      FS.writeFile('/data/f', new Uint8Array(200_000).fill(i));
      const before = disk.slot('a').bytes;
      storage.flush();
      if (disk.slot('b').bytes.length > 0) old ??= before;
      assert.ok(disk.used() <= 2 * 200_000 + (1 << 20) + 1000, `${disk.used()} bytes after ${i}`);
    }
    assert.ok(old, 'the log moved');
    assert.equal((await reload(disk)).FS.readFile('/data/f')[0], 39);
    // The new log is written, the old one was not emptied yet: the new one counts.
    const newer = disk.slot('a').bytes.length > 0 ? 'b' : 'a';
    disk.slot(newer).bytes = old;
    const { FS: again } = await reload(disk);
    assert.equal(again.readFile('/data/f')[0], 39);
    assert.equal(disk.slot(newer).bytes.length, 0);
  },

  async 'a full quota: the flush fails, the files stay, deleting makes room'(disk) {
    disk.quota = 10_000;
    const { FS, storage } = await worker(disk);
    FS.writeFile('/data/a', new Uint8Array(6_000));
    storage.flush();
    FS.writeFile('/data/b', new Uint8Array(6_000));
    assert.throws(() => storage.flush(), { name: 'QuotaExceededError' });
    assert.equal(FS.stat('/data/b').size, 6_000);
    assert.equal(storage.status().unsaved, 1);
    assert.match(storage.status().failure, /^QuotaExceededError/);
    assert.throws(() => storage.flush(), { name: 'QuotaExceededError' }); // it tries again
    FS.unlink('/data/b');
    FS.writeFile('/data/c', 'small');
    assert.equal(storage.flush(), 1);
    assert.deepEqual([storage.status().unsaved, storage.status().failure], [0, null]);
    assert.deepEqual(names((await reload(disk)).FS, '/data'), ['a', 'c']);
  },

  async 'clear empties the directory and the disk'(disk) {
    const { FS, storage } = await worker(disk);
    FS.mkdirTree('/data/a/b');
    FS.writeFile('/data/a/b/secret', 'secret');
    storage.flush();
    assert.equal(storage.clear(), 3);
    assert.equal(disk.used(), 0);
    assert.deepEqual(names(FS, '/data'), []);
    await later();
    assert.equal(disk.used(), 0);
    FS.writeFile('/data/new', 'new');
    storage.flush();
    assert.deepEqual(names((await reload(disk)).FS, '/data'), ['new']);
  },

  async 'a second worker is refused while the first runs'(disk) {
    const { FS, storage } = await worker(disk);
    FS.writeFile('/data/a', 'first');
    storage.flush();
    const second = await worker(disk, { mount: null });
    assert.equal(second.prepared.kind, 'memory');
    assert.throws(() => second.storage.mount({ mount: '/data', kind: 'opfs' }), { name: 'StorageInUse' });
    assert.deepEqual(second.storage.mount({ mount: '/data', kind: 'memory' }), { kind: 'memory', files: 0, bytes: 0 });
    assert.equal(text((await reload(disk)).FS, '/data/a'), 'first');
  },

  async 'what cannot be mounted says why'(disk) {
    const { storage } = await worker(disk, { mount: null });
    const refused = (args, message) => assert.throws(() => storage.mount(args), { name: 'StorageUnavailable', message });
    refused({ mount: '/data', kind: 'idbfs' }, /prepared is opfs, not idbfs/);
    refused({ mount: '', kind: 'opfs' }, /no directory to mount at/);
    assert.throws(() => storage.flush(), { message: 'no storage is mounted' });
    storage.mount({ mount: '/data/deep', kind: 'opfs' });
    refused({ mount: '/data', kind: 'opfs' }, /mounted at \/data\/deep/);
    const none = await reload(disk, { mount: null, prepare: { kind: 'floppy' } });
    assert.throws(() => none.storage.mount({ mount: '/data', kind: 'opfs' }), /no kind of storage: floppy/);
    disk.getDirectory = async () => { throw Object.assign(new Error('refused'), { name: 'SecurityError' }); };
    const refusing = await reload(disk, { mount: null }); // Node.js has no IndexedDB either
    assert.throws(() => refusing.storage.mount({ mount: '/data', kind: 'opfs' }), /neither OPFS nor IndexedDB/);
  },
};

(async () => {
  let failed = 0;
  console.error = () => {}; // the storage reports a failed automatic flush there
  for (const [name, test] of Object.entries(tests)) {
    try {
      await test(new Disk());
      console.log(`ok   ${name}`);
    } catch (error) {
      failed++;
      console.log(`FAIL ${name}\n${error.stack}`);
    }
  }
  const total = Object.keys(tests).length;
  console.log(`${total - failed} of ${total} tests passed.`);
  process.exitCode = failed ? 1 : 0;
})();
