(in-package #:web-worker-storage)

;;; The JavaScript half, for the build that puts the worker's files together.

(js-bridge-protocol:register-js-module
 "web-worker-storage"
 :pathname (asdf:system-relative-pathname "web-worker-storage" "js/web-worker-storage.js")
 :provides '("storage.mount" "storage.flush" "storage.clear" "storage.status"))
