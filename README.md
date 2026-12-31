# web-worker-storage

Files that outlive the web worker a Common Lisp image runs in. One directory of the image's file system is kept in the browser: in the origin private file system (OPFS), or in IndexedDB where a browser has no OPFS. Below it `open`, `with-open-file`, [`cl-stack-pathlib`](https://github.com/egao1980/cl-stack-pathlib) and [`cl-stack-config`](https://github.com/egao1980/cl-stack-config) work as anywhere else.

It has two halves: Lisp, over [`js-bridge-protocol`](https://github.com/egao1980/js-bridge-protocol), and [`js/web-worker-storage.js`](js/web-worker-storage.js), for any VM whose files are Emscripten's in-memory file system ([Miser](https://github.com/egao1980/miser) in a web worker is the one it is tested on). It needs no build option of the VM.

An application gets it from the facade [`cl-stack-web-worker`](https://github.com/egao1980/cl-stack-web-worker), which reads the mount from the configuration. The contract: [web-worker-storage.md](https://github.com/egao1980/cl-stack/blob/main/docs/capabilities/web-worker-storage.md). A demo in a browser: [cl-stack-demos `harness/web-worker-storage/`](https://github.com/egao1980/cl-stack-demos/tree/main/harness/web-worker-storage).

## Example

```lisp
(web-worker-storage:mount-storage)          ; at /data/, with the files that are there

(with-open-file (out "/data/notes.txt" :direction :output :if-exists :append
                                       :if-does-not-exist :create)
  (write-line "buy tea" out))

(web-worker-storage:flush)                  ; => :STORED, it is on the disk
```

In the worker's script:

```js
importScripts('miser-worker.js', 'js/js-bridge.js', 'js/web-worker.js', 'js/web-worker-storage.js');

const [miser] = await Promise.all([
  createMiser({ hostFunctions: jsBridge.hostFunctions }),
  webWorkerStorage.prepare(),               // lock and open the store, and read it
]);
webWorkerStorage.attach(miser.FS);
miser.boot(world);                          // from here on Lisp may call mount-storage
```

`prepare` does what a browser only does asynchronously, so that `mount-storage` and, on OPFS, `flush` are finished when they return. It never fails: `mount-storage` signals what went wrong. Its options: `kind` (default: `storage.kind` of the page's configuration, else `"opfs"`), `name` (which store of the origin; default: the directory of the worker's URL, so two applications of one origin do not share) and `wait` (milliseconds to wait for another tab, default 1000).

## When is a file safe?

- **`(flush)`** stores every change since the last flush, as one unit. On OPFS it returns `:stored` and the data is on the disk. On IndexedDB it returns `:pending`, and `:callback` runs in a later message.
- **Without it**, what a message changed is flushed as soon as that message has been handled. If that fails, only the console and `storage-status` say so, and the next `flush` tries again and signals. Call `flush` where the user is told that something is saved.
- **A crash or a closed tab** loses what was written after the last flush, never more, and never leaves half a flush.
- A stream's own buffer is not in its file yet: close the stream or call `finish-output` first.

## Conditions

| Condition | When | Restarts |
|---|---|---|
| `storage-error` (`storage-error-cause`) | the root; any other failure | `retry`, `continue` |
| `storage-full` | the quota is reached. The files stay in memory, the store as it was | `retry` (after deleting files), `continue` |
| `storage-unavailable` | no OPFS and no IndexedDB, `prepare` was not awaited, or nothing is mounted | from `mount-storage`: `retry`, `continue` (files in memory only) |
| `storage-in-use` | another tab has it open; a `storage-unavailable` | the same |

```lisp
(handler-bind ((web-worker-storage:storage-full
                 (lambda (condition)
                   (delete-file "/data/cache")
                   (web-worker-storage:retry condition))))
  (web-worker-storage:flush))
```

## Limits

- **One tab at a time.** The second tab of an application gets `storage-in-use` until the first is closed. A page that wants to try again reloads itself.
- All files are in memory while the application runs, and are read at the start. A changed file is written whole.
- On OPFS the store needs up to twice the size of the files, and 1 MiB.
- No locks between tabs beyond that one, no watching for changes, and `/home/web_user`, `/tmp` and every other directory are not kept.
- A file cannot be renamed from another directory into the mount: that is a different file system.
- The browser may delete the storage of a site under disk pressure, and the user can. A page can ask it not to with `navigator.storage.persist()`, which a worker cannot call.
- Access times and owners are not kept; modes, modification times and symbolic links are.

## Tests

| | What | How |
|---|---|---|
| `cl-repo test` | the Lisp half on any Lisp: a loopback browser over a real directory | in CI |
| [`tests/js/run.js`](tests/js/run.js) | the JavaScript half on the VM's file system under Node.js, with a fake OPFS: a crash at any byte of a flush, a full quota | by `tests/wasm/run.sh` |
| [`tests/wasm/run.sh`](tests/wasm/run.sh) | both halves on Miser's VM under Node.js, in a whole world and one stripped to level 3 | needs a built Miser checkout; its head says how |
| [`tests/browser/run.js`](tests/browser/run.js) | OPFS and IndexedDB in headless Edge: reloads, a killed browser, two tabs, a small quota | `node --experimental-websocket tests/browser/run.js SITE` |

License: MIT
