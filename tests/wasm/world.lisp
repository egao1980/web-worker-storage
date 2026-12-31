;;;; world.lisp -- The world of tests/wasm/run.js and tests/browser/run.js: web-worker-storage
;;;; and the systems that use its files, on Miser, and the operations the tests call.

(in-package #:cl-user)

;; run.sh gives the paths: the VM under Node.js does not see the environment.
(defvar *systems*)
(defvar *storage-source*)
(defvar *fasls*)

(asdf:initialize-source-registry
 (list :source-registry (list :tree *systems*) (list :directory *storage-source*)
       :ignore-inherited-configuration))
(asdf:initialize-output-translations
 (list :output-translations (list t *fasls*) :ignore-inherited-configuration))
(asdf:load-system "js-bridge-backend-miser")
(asdf:load-system "web-worker-storage")
(asdf:load-system "cl-stack-pathlib")
(asdf:load-system "cl-stack-config")

(defpackage #:storage-world
  (:use #:cl)
  (:local-nicknames (#:bridge #:js-bridge-protocol)
                    (#:storage #:web-worker-storage)
                    (#:path #:cl-stack-pathlib))
  (:export #:start #:entry))

(in-package #:storage-world)

(defvar *told* '()
  "What the callbacks of FLUSH and CLEAR-STORAGE got, newest first.")

(defun object (&rest plist)
  (loop with table = (make-hash-table :test 'equal)
        for (key value) on plist by #'cddr
        do (setf (gethash key table) value)
        finally (return table)))

(defun told (result)
  (push (if (typep result 'condition)
            (symbol-name (type-of result))
            (string-downcase result))
        *told*))

(defun below-mount (file)
  (merge-pathnames file (storage:storage-mount storage:*storage*)))

;;; A STORAGE-ERROR that is not handled is the answer, with its type as the name.
(defmacro define-storage-operation (name (&rest keys) &body body)
  "An operation whose argument is an object with KEYS. When it has a true \"continue\", a
STORAGE-ERROR is answered with the restart CONTINUE."
  `(bridge:define-operation ,name (args)
     (let ,(loop for key in keys
                 collect `(,key (and (hash-table-p args)
                                     (gethash ,(string-downcase key) args))))
       (handler-bind ((storage:storage-error
                        (lambda (condition)
                          (when (and (hash-table-p args) (gethash "continue" args))
                            (continue condition)))))
         ,@body))))

(define-storage-operation "mount" (kind)
  (storage:storage-kind (storage:mount-storage :kind (or kind "opfs"))))

(define-storage-operation "write" (via file text)
  (cond ((string= via "open")
         (let ((out (open (below-mount file) :direction :output :if-exists :supersede)))
           (write-string text out)
           (close out)))
        ((string= via "append")
         (with-open-file (out (below-mount file) :direction :output :if-exists :append
                                                 :if-does-not-exist :create)
           (write-string text out)))
        ((string= via "pathlib")
         (path:mkdir (path:parent (below-mount file)) :parents t :exist-ok t)
         (path:write-text (below-mount file) text))
        ((string= via "pathlib atomic")
         (path:write-text (below-mount file) text :atomic t)))
  t)

(define-storage-operation "fill" (file bytes)
  ;; Random octets: a browser may compress what it stores.
  (let ((block (make-array 100000 :element-type '(unsigned-byte 8))))
    (map-into block (lambda () (random 256)))
    (with-open-file (out (below-mount file) :direction :output :if-exists :supersede
                                            :element-type '(unsigned-byte 8))
      (loop for left = bytes then (- left (length block))
            while (plusp left)
            do (write-sequence block out :end (min left (length block))))))
  t)

(define-storage-operation "read" (via file key)
  (cond ((string= via "open")
         (with-open-file (in (below-mount file) :if-does-not-exist nil)
           (if in (read-line in nil "") :null)))
        ((string= via "pathlib")
         (path:read-text (below-mount file)))
        ((string= via "config")
         (cl-stack-config:get-string (cl-stack-config:load-config (below-mount file) :env nil)
                                     key))))

(define-storage-operation "delete" (file)
  (delete-file (below-mount file))
  t)

(define-storage-operation "flush" ()
  (string-downcase (storage:flush :callback #'told :error-callback #'told)))

(define-storage-operation "clear" ()
  (string-downcase (storage:clear-storage :callback #'told :error-callback #'told)))

(define-storage-operation "status" ()
  (let ((status (storage:storage-status)))
    (object "kind" (getf status :kind)
            "files" (getf status :files :null)
            "bytes" (getf status :bytes :null)
            "unsaved" (getf status :unsaved :null)
            "failure" (or (getf status :failure) :null))))

(bridge:define-operation "told" (args)
  (declare (ignore args))
  (prog1 (coerce (reverse *told*) 'vector)
    (setf *told* '())))

(bridge:define-operation "missing" (args)
  (declare (ignore args))
  (coerce (bridge:missing-js-functions) 'vector))

(defun start (text)
  "Called by JavaScript once: set the bridge."
  (declare (ignore text))
  (setf bridge:*js-bridge* (js-bridge-backend-miser:make-miser-bridge))
  (bridge:bridge-name bridge:*js-bridge*))

(defun entry (text)
  "Called by JavaScript with each message."
  (bridge:handle-message text))
