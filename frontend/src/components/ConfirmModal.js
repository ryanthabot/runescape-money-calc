import { useId } from 'react';
import { AlertIcon } from './icons';
import Modal from './Modal';

// Centered destructive-action dialog: the danger wrapper over Modal. Focus
// lands on Cancel — Modal focuses the footer's first control, and Cancel is
// first — so an accidental Enter can't delete anything.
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
  const messageId = useId();
  return (
    <Modal
      title={title}
      role="alertdialog"
      icon={<AlertIcon size={24} />}
      className="modal-dialog--danger"
      describedBy={message ? messageId : undefined}
      onClose={onCancel}
      busy={busy}
      footer={
        <>
          <button type="button" className="modal-cancel-btn" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className="modal-confirm-btn"
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? busyLabel : confirmLabel}
          </button>
        </>
      }
    >
      {message && (
        <p className="modal-message" id={messageId}>
          {message}
        </p>
      )}
    </Modal>
  );
}

export default ConfirmModal;
