(in-package #:web-worker-storage/tests)

;;; What is written through each file interface is there after a reload. The same steps run
;;; on the VM for a web worker in tests/wasm.

(defun read-line-of (file)
  (with-open-file (in file) (read-line in)))

(deftest files-survive-a-reload
  (let ((browser (make-instance 'browser)))
    (with-worker (browser)
      (testing "open, and with-open-file to append"
        (let ((out (open (merge-pathnames "open.txt" mount) :direction :output)))
          (write-string "open" out)
          (close out))
        (with-open-file (out (merge-pathnames "open.txt" mount)
                             :direction :output :if-exists :append)
          (write-line " and append" out)))
      (testing "cl-stack-pathlib, in a new directory"
        (let ((directory (path:join mount "notes")))
          (path:mkdir directory)
          (path:write-text (path:join directory "today.txt") "pathlib")))
      (testing "a configuration file"
        (write-text "greeting = \"Hello\"" (merge-pathnames "app.toml" mount)))
      (ok (eq :stored (flush)))
      (write-text "never flushed" (merge-pathnames "late.txt" mount)))
    (with-worker (browser)
      (ok (string= "open and append" (read-line-of (merge-pathnames "open.txt" mount))))
      (ok (string= "pathlib" (path:read-text (path:join mount "notes" "today.txt"))))
      (ok (string= "Hello" (cl-stack-config:get-string
                            (cl-stack-config:load-config (merge-pathnames "app.toml" mount) :env nil)
                            "greeting")))
      (ok (null (probe-file (merge-pathnames "late.txt" mount)))))))
