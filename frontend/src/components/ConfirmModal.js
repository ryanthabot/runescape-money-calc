import { useId } from 'react';
import { AlertIcon } from './icons';
import Modal from './Modal';

// Destructive-action dialog: the danger wrapper over Modal. Everything is
// centred, there is no close button (Cancel is the way out) and the action is
// red. Focus lands on Cancel — Modal focuses the footer's first control, and
// Cancel is first — so an accidental Enter can't delete anything.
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
      icon={<AlertIcon size={20} />}
      className="modal-dialog--danger"
      describedBy={message ? messageId : undefined}
      onClose={onCancel}
      busy={busy}
      closeButton={false}
      footer={
        <>
          <button type="button" className="ds-btn" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className="ds-btn ds-btn--danger"
            onClick={onConfirm}
            disabled={busy}
          >
            {busy && <span className="ds-btn-spinner" aria-hidden="true" />}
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
