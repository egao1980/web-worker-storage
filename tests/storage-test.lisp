(in-package #:web-worker-storage/tests)

;;; Mounting, the flush rule and the conditions.

(defun failing-bridge (function condition)
  (let ((bridge (bridge:make-loopback-bridge)))
    (bridge:loopback-register bridge function
                              (lambda (args) (declare (ignore args)) (error condition :text "no")))
    bridge))

(defun write-text (text file)
  (with-open-file (out file :direction :output :if-exists :supersede)
    (write-string text out)))

(deftest what-javascript-is-asked-to-mount
  (let ((bridge (start-worker (make-instance 'browser)))
        (*storage* nil))
    (bridge:loopback-register bridge "storage.mount" (lambda (args) (declare (ignore args)) (object "kind" "idbfs")))
    (bridge:with-js-bridge (bridge)
      (let ((storage (mount-storage)))
        (testing "the defaults"
          (destructuring-bind (name . args) (first (bridge:loopback-calls bridge))
            (ok (string= "storage.mount" name))
            (ok (string= "/data" (gethash "mount" args)))
            (ok (string= "opfs" (gethash "kind" args)))))
        (testing "the storage has the kind the browser gave"
          (ok (string= "idbfs" (storage-kind storage)))
          (ok (equal #p"/data/" (storage-mount storage)))
          (ok (eq storage *storage*)))))))

(deftest a-flush-is-finished-when-it-returns
  (let ((browser (make-instance 'browser)))
    (with-worker (browser)
      (write-text "one" (merge-pathnames "note.txt" mount))
      (ok (zerop (hash-table-count (browser-disk browser))))
      (let ((told '()))
        (ok (eq :stored (flush :callback (lambda (result) (push result told)))))
        (ok (equal '(:stored) told)))
      (ok (= 1 (hash-table-count (browser-disk browser)))))))

(deftest on-indexeddb-a-flush-is-finished-later
  (let ((browser (make-instance 'browser :kind "idbfs"))
        (told '()))
    (with-worker (browser :kind "idbfs")
      (write-text "one" (merge-pathnames "note.txt" mount))
      (ok (eq :pending (flush :callback (lambda (result) (push result told)))))
      (ok (null told))
      (bridge:loopback-pump bridge:*js-bridge*)
      (ok (equal '(:stored) told))
      (testing "a failure goes to the error callback"
        (setf (browser-quota browser) 1)
        (flush :callback (lambda (result) (push result told))
               :error-callback (lambda (condition) (push condition told)))
        (bridge:loopback-pump bridge:*js-bridge*)
        (ok (typep (first told) 'storage-error))
        (ok (= 2 (length told)))))))

(deftest a-full-quota
  (let ((browser (make-instance 'browser)))
    (with-worker (browser)
      (let ((big (merge-pathnames "big" mount)))
        (setf (browser-quota browser) 10)
        (write-text "more than ten octets" big)
        (testing "is storage-full, with the failure of the call"
          (let ((condition (handler-case (flush) (storage-full (condition) condition))))
            (ok (typep condition 'storage-full))
            (ok (string= "QuotaExceededError"
                         (bridge:js-call-error-name (storage-error-cause condition))))
            (ok (search "No space available" (princ-to-string condition)))))
        (testing "continue: the files stay in memory"
          (ok (eq :unsaved (handler-bind ((storage-full #'continue)) (flush))))
          (ok (probe-file big)))
        (testing "retry, after something made room"
          (ok (eq :stored (handler-bind ((storage-full
                                           (lambda (condition)
                                             (delete-file big)
                                             (retry condition))))
                            (flush)))))))))

(deftest-parametrize no-storage
    ((javascript lisp) :ids ("in-use" "unavailable")
     ('|StorageInUse| 'storage-in-use)
     ('|StorageUnavailable| 'storage-unavailable))
  (bridge:with-js-bridge ((failing-bridge "storage.mount" javascript))
    (let ((*storage* nil))
      (ok (eq lisp (handler-case (mount-storage) (storage-unavailable (condition) (type-of condition)))))
      (ok (null *storage*))
      (testing "continue: files in memory, and flush says so"
        (let ((storage (handler-bind ((storage-unavailable #'continue)) (mount-storage)))
              (told '()))
          (ok (string= "memory" (storage-kind storage)))
          (ok (eq :memory (flush :callback (lambda (result) (push result told)))))
          (ok (equal '(:memory) told))
          (ok (equal '(:kind "memory" :mount #p"/data/") (storage-status))))))))

(deftest the-javascript-half-is-missing
  (bridge:with-js-bridge ((bridge:make-loopback-bridge))
    (ok (signals (mount-storage) 'storage-unavailable))))

(deftest kind-memory-asks-nobody
  (let ((bridge (bridge:make-loopback-bridge))
        (*storage* nil))
    (bridge:with-js-bridge (bridge)
      (ok (string= "memory" (storage-kind (mount-storage :kind "memory"))))
      (ok (eq :memory (flush)))
      (ok (eq :memory (clear-storage)))
      (ok (null (bridge:loopback-calls bridge))))))

(deftest nothing-is-mounted
  (let ((*storage* nil))
    (ok (signals (flush) 'storage-unavailable))
    (ok (signals (clear-storage) 'storage-unavailable))
    (ok (signals (storage-status) 'storage-unavailable))))

(deftest clearing
  (let ((browser (make-instance 'browser)))
    (with-worker (browser)
      (write-text "secret" (merge-pathnames "note.txt" mount))
      (flush)
      (ok (eq :stored (clear-storage)))
      (ok (null (probe-file (merge-pathnames "note.txt" mount))))
      (ok (zerop (hash-table-count (browser-disk browser)))))))

(deftest status
  (let ((browser (make-instance 'browser)))
    (with-worker (browser)
      (ok (equal (list :kind "opfs" :mount mount :files 2 :bytes 30 :unsaved 1 :failure nil)
                 (storage-status))))))

(deftest the-javascript-module
  (let ((module (bridge:find-js-module "web-worker-storage")))
    (ok (probe-file (bridge:js-module-pathname module)))
    (ok (null (set-difference '("storage.mount" "storage.flush" "storage.clear" "storage.status")
                              (bridge:js-module-provides module) :test #'string=)))))
