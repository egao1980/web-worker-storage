(defpackage #:web-worker-storage
  (:use #:cl)
  (:import-from #:js-bridge-protocol
                #:*js-bridge*
                #:js-call
                #:js-call-async
                #:js-call-error
                #:js-call-error-name
                #:js-call-error-message
                #:retry)
  (:export
   #:mount-storage
   #:flush
   #:clear-storage
   #:storage-status
   #:*storage*
   #:storage
   #:storage-mount
   #:storage-kind
   ;; conditions and restarts
   #:storage-error
   #:storage-error-cause
   #:storage-unavailable
   #:storage-in-use
   #:storage-full
   #:retry))
