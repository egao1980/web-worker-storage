(in-package #:web-worker-storage)

;;; What js/web-worker-storage.js throws, as conditions. CONTINUE is the CLHS restart,
;;; RETRY that of js-bridge-protocol.

(define-condition storage-error (error)
  ((cause :initarg :cause :initform nil :reader storage-error-cause))
  (:report (lambda (condition stream)
             (format stream "The storage failed~@[: ~a~]" (cause-message condition))))
  (:documentation "The root of the errors of this package. STORAGE-ERROR-CAUSE is the
JS-CALL-ERROR behind it, or NIL."))

(define-condition storage-unavailable (storage-error)
  ()
  (:report (lambda (condition stream)
             (format stream "There is no persistent storage: ~a"
                     (or (cause-message condition) "MOUNT-STORAGE was not called"))))
  (:documentation "Nothing can be mounted, or nothing is. From MOUNT-STORAGE, restart
CONTINUE goes on with files in memory only."))

(define-condition storage-in-use (storage-unavailable)
  ()
  (:documentation "Another tab or worker of the application has the storage open."))

(define-condition storage-full (storage-error)
  ()
  (:report (lambda (condition stream)
             (format stream "The browser gives the storage no more room~@[: ~a~]"
                     (cause-message condition))))
  (:documentation "The quota is reached. The files are in memory as they were written, and
the store holds what the last flush wrote. Restarts: RETRY, after files were deleted, and
CONTINUE."))

(defun cause-message (condition)
  (when (storage-error-cause condition)
    (js-call-error-message (storage-error-cause condition))))

(defun storage-failure (cause)
  "The condition of this package for CAUSE, a JS-CALL-ERROR."
  (let ((name (js-call-error-name cause)))
    (make-condition (cond ((equal name "QuotaExceededError") 'storage-full)
                          ((equal name "StorageInUse") 'storage-in-use)
                          ((or (equal name "StorageUnavailable")
                               (typep cause 'js-bridge-protocol:js-function-missing))
                           'storage-unavailable)
                          (t 'storage-error))
                    :cause cause)))
