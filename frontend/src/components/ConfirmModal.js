import React, { useEffect, useRef } from 'react';
import { AlertIcon } from './icons';

// Centered destructive-action dialog: dimmed backdrop, ESC or click-outside
// cancels, focus lands on Cancel so an accidental Enter can't delete anything.
function ConfirmModal({
  title = 'Are you sure?',
  message,
  confirmLabel = 'Delete',
  cancelLabel = 'Cancel',
  busyLabel = 'Working…',
  busy = false,
  onConfirm,
  onCancel,
}) {
  const cancelRef = useRef(null);

  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e) => {
      if (e.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel, busy]);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div
        className="modal-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-modal-title"
        aria-describedby="confirm-modal-message"
      >
        <div className="modal-icon">
          <AlertIcon size={24} />
        </div>
        <h3 className="modal-title" id="confirm-modal-title">
          {title}
        </h3>
        {message && (
          <p className="modal-message" id="confirm-modal-message">
            {message}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" className="modal-cancel-btn" ref={cancelRef} onClick={onCancel}>
            {cancelLabel}
          </button>
          <button type="button" className="modal-confirm-btn" onClick={onConfirm} disabled={busy}>
            {busy ? busyLabel : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export default ConfirmModal;
