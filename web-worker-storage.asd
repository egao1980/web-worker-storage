(defsystem "web-worker-storage"
  :version "0.1.0"
  :description "Files that outlive the web worker a Lisp image runs in: a directory of its file system kept in the browser's origin private file system or IndexedDB, over js-bridge-protocol"
  :author "Nikolai Matiushev"
  :license "MIT"
  :depends-on ((:version "js-bridge-protocol" "0.1.0"))
  :serial t
  :components ((:module "src"
                :serial t
                :components ((:file "package")
                             (:file "conditions")
                             (:file "storage")
                             (:file "module")))
               ;; The file of the registered JavaScript module.
               (:module "js"
                :components ((:static-file "web-worker-storage.js"))))
  :in-order-to ((test-op (test-op "web-worker-storage/tests"))))

(defsystem "web-worker-storage/tests"
  :depends-on ("web-worker-storage"
               (:version "cl-stack-config" "0.3.2")
               (:version "cl-stack-pathlib" "0.30.1")
               (:version "rove" "0.16.4"))
  :pathname "tests"
  :serial t
  :components ((:file "package")
               (:file "browser")
               (:file "storage-test")
               (:file "files-test"))
  :perform (test-op (o c)
                    (unless (symbol-call :rove :run c)
                      (error "tests failed for ~A" (component-name c)))))
