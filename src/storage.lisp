(in-package #:web-worker-storage)

;;; Mounting and flushing. The files themselves are those of the Lisp: OPEN and everything
;;; built on it work below the mount as anywhere else.

(defvar *storage* nil
  "The STORAGE that MOUNT-STORAGE mounted last, or NIL.")

(defclass storage ()
  ((mount :initarg :mount :reader storage-mount
          :documentation "The directory pathname of the mount.")
   (kind :initarg :kind :reader storage-kind
         :documentation "Where the files are kept: \"opfs\", \"idbfs\" (IndexedDB) or
\"memory\", which is nowhere."))
  (:documentation "A mounted directory. MOUNT-STORAGE makes one."))

(defmethod print-object ((storage storage) stream)
  (print-unreadable-object (storage stream :type t)
    (format stream "~a ~a" (storage-kind storage) (storage-mount storage))))

(defun call-with-restarts (function report value)
  "Call FUNCTION. A JS-CALL-ERROR is signalled as this package's condition, with the restarts
RETRY and CONTINUE; the latter has REPORT and returns VALUE."
  (loop
    (handler-case (return (funcall function))
      (js-call-error (cause)
        (restart-case (error (storage-failure cause))
          (retry ()
            :report "Try again.")
          (continue ()
            :report (lambda (stream) (write-string report stream))
            (return value)))))))

(defun mount-storage (&key (mount #p"/data/") (kind "opfs"))
  "Mount the persistent storage at MOUNT, an absolute directory pathname, with the files
that are in it. Sets *STORAGE* to the STORAGE and returns it.

KIND is \"opfs\", which is IndexedDB in a browser without OPFS (see STORAGE-KIND), \"idbfs\"
or \"memory\", which mounts nothing and calls no JavaScript: MOUNT is then an ordinary
directory, made if it is not there.

Signals STORAGE-IN-USE when another tab has the storage open and STORAGE-UNAVAILABLE when
there is none; restart CONTINUE goes on with files in memory only, as kind \"memory\"."
  (let ((actual (if (string= kind "memory")
                    kind
                    (call-with-restarts
                     (lambda ()
                       (let ((args (make-hash-table :test 'equal)))
                         (setf (gethash "mount" args) (string-right-trim "/" (namestring mount))
                               (gethash "kind" args) kind)
                         (gethash "kind" (js-call "storage.mount" args))))
                     "Go on with files in memory only."
                     "memory"))))
    (when (string= actual "memory")
      (ensure-directories-exist mount))
    (setf *storage* (make-instance 'storage :mount mount :kind actual))))

(defun current-storage (storage)
  (or storage (error 'storage-unavailable)))

(defun change-store (name storage callback error-callback)
  "Call the JavaScript function NAME, which changes the store of STORAGE."
  (flet ((done (result)
           (when callback
             (funcall callback result))
           result))
    (let ((kind (storage-kind (current-storage storage))))
      (cond ((string= kind "memory")
             (done :memory))
            ((string= kind "idbfs")
             (call-with-restarts
              (lambda ()
                (js-call-async name :null
                               (lambda (count)
                                 (declare (ignore count))
                                 (done :stored))
                               :error-callback (lambda (cause)
                                                 (funcall (or error-callback #'error)
                                                          (storage-failure cause))))
                :pending)
              "Leave the store as it is."
              :unsaved))
            ((eq :unsaved (call-with-restarts (lambda () (js-call name :null))
                                              "Leave the store as it is."
                                              :unsaved))
             :unsaved)
            (t (done :stored))))))

(defun flush (&key (storage *storage*) callback error-callback)
  "Store the files below the mount that changed since the last flush, as one unit. Returns

  :STORED   they are on the disk (kind \"opfs\")
  :PENDING  they will be, in a later message (kind \"idbfs\")
  :MEMORY   nothing is persistent here (kind \"memory\")
  :UNSAVED  the flush failed and restart CONTINUE was used

CALLBACK is a function of :STORED or :MEMORY, called when that is so: before FLUSH returns,
or in the later message. A flush that fails signals STORAGE-FULL or another STORAGE-ERROR,
with the restarts RETRY and CONTINUE. One that fails later passes the condition to
ERROR-CALLBACK, or signals it there when that is NIL.

A stream's own buffer is not in its file yet: close it or call FINISH-OUTPUT first. What is
not flushed when the message has been handled is flushed then, by JavaScript; a failure
of that one is only in the console and in STORAGE-STATUS, and the next FLUSH tries again."
  (change-store "storage.flush" storage callback error-callback))

(defun clear-storage (&key (storage *storage*) callback error-callback)
  "Delete everything below the mount, on the disk too: old contents do not stay behind in
the store. Returns and signals as FLUSH does. Of kind \"memory\", deletes nothing."
  (change-store "storage.clear" storage callback error-callback))

(defun storage-status (&key (storage *storage*))
  "What STORAGE holds, as a plist: :KIND and :MOUNT; and unless the kind is \"memory\", the
number of :FILES and their :BYTES, how many changes are :UNSAVED, and the :FAILURE of the
last flush, a string or NIL."
  (let ((kind (storage-kind (current-storage storage))))
    (list* :kind kind
           :mount (storage-mount storage)
           (unless (string= kind "memory")
             (let ((status (js-call "storage.status" :null)))
               (flet ((value (key) (gethash key status)))
                 (list :files (value "files")
                       :bytes (value "bytes")
                       :unsaved (value "unsaved")
                       :failure (if (eq :null (value "failure")) nil (value "failure")))))))))
