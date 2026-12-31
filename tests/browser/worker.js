// worker.js -- The worker of tests/browser/run.js: the VM, the world of tests/wasm and the
// storage. A request is { op, args } for an operation of the world.
'use strict';
importScripts('miser-worker.js', 'js-bridge.js', 'web-worker.js', 'web-worker-storage.js');

const kind = new URLSearchParams(location.search).get('kind') ?? 'opfs';
webWorkerHost.config = { storage: { kind } };

const start = (async () => {
  const [miser, world] = await Promise.all([
    createMiser({ hostFunctions: jsBridge.hostFunctions }),
    fetch('world.mir').then((response) => response.arrayBuffer()),
  ]);
  await webWorkerStorage.prepare();
  webWorkerStorage.attach(miser.FS);
  miser.boot(new Uint8Array(world));
  miser.call('storage-world:start', '');
  jsBridge.connect((text) => miser.call('storage-world:entry', text));
  return miser;
})();

onmessage = async ({ data }) => {
  const miser = await start;
  postMessage(JSON.parse(miser.call('storage-world:entry', JSON.stringify({ kind: 'call', id: 1, ...data }))));
};
