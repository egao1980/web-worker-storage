// fake-opfs.js -- As much of the origin private file system as web-worker-storage.js uses,
// in memory, for Node.js. The bytes of its files, its quota and a crash are the test's to
// choose. What a real browser does is tested in tests/browser.
'use strict';

const failure = (name) => Object.assign(new Error(name), { name });

class File {
  bytes = new Uint8Array(0);
  open = null;
}

class Handle {
  #disk; #file;
  constructor(disk, file) { this.#disk = disk; this.#file = file; file.open = this; }
  #check() { if (this.#file.open !== this) throw failure('InvalidStateError'); }
  getSize() { this.#check(); return this.#file.bytes.length; }
  read(into, { at }) { this.#check(); into.set(this.#file.bytes.subarray(at, at + into.length)); return into.length; }
  write(from, { at }) {
    this.#check();
    const size = Math.max(this.#file.bytes.length, at + from.length);
    if (this.#disk.used() + size - this.#file.bytes.length > this.#disk.quota) throw failure('QuotaExceededError');
    const bytes = new Uint8Array(size);
    bytes.set(this.#file.bytes);
    bytes.set(from, at);
    this.#file.bytes = bytes;
    this.#disk.written += from.length;
    return from.length;
  }
  truncate(size) { this.#check(); const bytes = new Uint8Array(size); bytes.set(this.#file.bytes.subarray(0, size)); this.#file.bytes = bytes; }
  flush() { this.#check(); }
  close() { if (this.#file.open === this) this.#file.open = null; }
}

class Disk {
  files = new Map(); // full path -> File
  quota = Infinity;
  written = 0;
  used() { return [...this.files.values()].reduce((sum, file) => sum + file.bytes.length, 0); }
  // The worker is gone: nobody holds a file any more.
  release() { for (const file of this.files.values()) file.open = null; }
  slot(name) { return [...this.files].find(([path]) => path.endsWith('/' + name))[1]; }
  async getDirectory() { return this.#directory(''); }
  #directory(path) {
    return {
      getDirectoryHandle: async (name) => this.#directory(`${path}/${name}`),
      getFileHandle: async (name) => {
        const full = `${path}/${name}`;
        if (!this.files.has(full)) this.files.set(full, new File());
        const file = this.files.get(full);
        return { createSyncAccessHandle: async () => {
          if (file.open) throw failure('NoModificationAllowedError');
          return new Handle(this, file);
        } };
      },
    };
  }
}

// Make DISK this Node.js process's OPFS.
function install(disk) {
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { storage: disk } });
}

module.exports = { Disk, install };
