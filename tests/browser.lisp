(in-package #:web-worker-storage/tests)

;;; A browser in Lisp: the four functions of js/web-worker-storage.js on the loopback
;;; bridge, over a real directory. The disk is a table from relative names to octets that
;;; outlives the bridge, as the browser's storage outlives a worker.

(defclass browser ()
  ((disk :initform (make-hash-table :test 'equal) :reader browser-disk)
   (kind :initarg :kind :initform "opfs" :reader browser-kind)
   (quota :initform nil :accessor browser-quota)
   (mount :initform nil :accessor browser-mount)))

(define-condition js-error (error)
  ((text :initarg :text :reader js-error-text))
  (:report (lambda (condition stream) (write-string (js-error-text condition) stream))))

;;; The name of a loopback failure is the name of its type.
(define-condition |QuotaExceededError| (js-error) ())
(define-condition |StorageInUse| (js-error) ())
(define-condition |StorageUnavailable| (js-error) ())

(defun read-octets (file)
  (with-open-file (in file :element-type '(unsigned-byte 8))
    (let ((octets (make-array (file-length in) :element-type '(unsigned-byte 8))))
      (read-sequence octets in)
      octets)))

(defun files-below (directory)
  (loop for file in (directory (merge-pathnames "**/*.*" directory))
        when (pathname-name file)
          collect (cons (enough-namestring file (truename directory)) (read-octets file))))

(defun object (&rest plist)
  (loop with table = (make-hash-table :test 'equal)
        for (key value) on plist by #'cddr
        do (setf (gethash key table) value)
        finally (return table)))

(defun store-files (browser)
  (let* ((files (files-below (browser-mount browser)))
         (size (reduce #'+ files :key (lambda (file) (length (cdr file))))))
    (when (and (browser-quota browser) (> size (browser-quota browser)))
      (error '|QuotaExceededError| :text "No space available for this operation"))
    (clrhash (browser-disk browser))
    (loop for (name . octets) in files
          do (setf (gethash name (browser-disk browser)) octets))
    (length files)))

(defun mount-disk (browser args)
  (setf (browser-mount browser)
        (uiop:ensure-directory-pathname (gethash "mount" args)))
  (loop for name being the hash-keys of (browser-disk browser) using (hash-value octets)
        for file = (merge-pathnames name (browser-mount browser))
        do (ensure-directories-exist file)
           (with-open-file (out file :direction :output :element-type '(unsigned-byte 8))
             (write-sequence octets out)))
  (object "kind" (browser-kind browser) "files" (hash-table-count (browser-disk browser))))

(defun start-worker (browser)
  "A bridge to BROWSER, as a new worker has one. IndexedDB answers later."
  (let ((bridge (bridge:make-loopback-bridge)))
    (flet ((on-store (name function)
             (if (string= (browser-kind browser) "idbfs")
                 (bridge:loopback-register
                  bridge name
                  (lambda (args emit)
                    (declare (ignore args))
                    (handler-case (funcall emit (funcall function))
                      (js-error (condition)
                        (funcall emit :null :error (js-error-text condition)))))
                  :async t)
                 (bridge:loopback-register
                  bridge name (lambda (args) (declare (ignore args)) (funcall function))))))
      (bridge:loopback-register bridge "storage.mount"
                                (lambda (args) (mount-disk browser args)))
      (on-store "storage.flush" (lambda () (store-files browser)))
      (on-store "storage.clear"
                (lambda ()
                  (dolist (file (files-below (browser-mount browser)))
                    (delete-file (merge-pathnames (car file) (browser-mount browser))))
                  (store-files browser))))
    (bridge:loopback-register
     bridge "storage.status"
     (lambda (args)
       (declare (ignore args))
       (object "kind" (browser-kind browser) "files" 2 "bytes" 30 "unsaved" 1
               "failure" :null)))
    bridge))

(defmacro with-worker ((browser &key (mount 'mount) (kind "opfs")) &body body)
  "Run BODY as the code of a new worker of BROWSER, with its storage mounted at MOUNT, a new
empty directory."
  `(call-with-worker ,browser ,kind (lambda (,mount) (declare (ignorable ,mount)) ,@body)))

(defun call-with-worker (browser kind function)
  (path:with-temp-directory (directory)
    (let ((mount (uiop:ensure-directory-pathname (path:as-namestring directory)))
          (*storage* nil))
      (bridge:with-js-bridge ((start-worker browser))
        (mount-storage :mount mount :kind kind)
        (funcall function mount)))))
