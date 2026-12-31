#!/usr/bin/env bash
# run.sh -- Test the storage on Miser's VM for a web worker, under Node.js with a fake OPFS,
# and put together what tests/browser/run.js needs. The environment names, as absolute paths,
#
#   MISER    a checkout of egao1980/miser, branch cl-stack, after
#            make JIT=0 FFI=0 release && make wasm wasm-worker   (Emscripten 4.0.20)
#   ASDF     Miser's port of asdf.lisp (build/libraries/miser-asdf/ after
#            sbcl --script tools/libraries.lisp there)
#   SYSTEMS  a directory with the sources of this system's dependencies, of its tests' and
#            of js-bridge-backend-miser
#   WORK     a directory for what the test builds; WORK/site is for tests/browser/run.js
#
# The world is built on the wasm VM and saved twice: whole, and stripped to level 3.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
source=$(cd "$here/../.." && pwd)
mkdir -p "$WORK/fasl" "$WORK/site"

wasm() { node "$MISER/build/miser.js" --control-stack-size 16 "$@"; }
logged() { "$@" > "$WORK/log.txt" 2>&1 || { tail -40 "$WORK/log.txt"; exit 1; }; }

if [[ ! -s "$WORK/asdf.tape" ]]; then
  logged wasm "$MISER/build/miser.mir" -e "(compile-file \"$ASDF\" :output-file \"$WORK/asdf.tape\")"
fi
logged wasm "$MISER/build/miser.mir" \
  -e "(push #p\"$MISER/build/modules/\" miser-ext:*module-directories*)" \
  -e "(defvar *systems* #p\"$SYSTEMS/\")" -e "(defvar *storage-source* #p\"$source/\")" \
  -e "(defvar *fasls* #p\"$WORK/fasl/**/*.*\")" -l "$WORK/asdf.tape" -l "$here/world.lisp" \
  -e "(miser-exe:save-the-world \"$WORK/base.mir\" :exit t)"
for level in 0 3; do
  logged wasm "$WORK/base.mir" -e "(miser-exe:save-the-world \"$WORK/storage-$level.mir\"
    :keep-functions '(storage-world:start storage-world:entry) :level $level :exit t)"
done

bridge=$(dirname "$(find "$SYSTEMS" -name js-bridge.js | head -1)")
cp "$MISER/build/miser-worker.js" "$MISER/build/miser-worker.wasm" "$bridge/js-bridge.js" "$bridge/web-worker.js" \
   "$source/js/web-worker-storage.js" "$source/tests/browser/worker.js" "$source/tests/browser/index.html" "$WORK/site/"
cp "$WORK/storage-3.mir" "$WORK/site/world.mir"

node "$source/tests/js/run.js" "$WORK/site/miser-worker.js" "$bridge/js-bridge.js"
node "$here/run.js" "$WORK/site" "$WORK/storage-0.mir" "$WORK/storage-3.mir"
