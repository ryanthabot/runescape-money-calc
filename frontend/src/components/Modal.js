import { useEffect, useId, useRef } from 'react';

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

// General dialog over the shared .modal-backdrop/.modal-dialog rules: dimmed
// backdrop, Escape or a backdrop click closes (never while busy), focus starts
// on the footer's first control — or the dialog itself when there is no
// footer — and Tab and Shift+Tab cycle inside it. Closing hands focus back to
// the element that had it. ConfirmModal is its danger wrapper; form modals add
// the modal-dialog--form modifier.
function Modal({
  title,
  children,
  footer,
  onClose,
  busy = false,
  role = 'dialog',
  icon,
  className = '',
  describedBy,
}) {
  const titleId = useId();
  const dialogRef = useRef(null);

  useEffect(() => {
    const opener = document.activeElement;
    const dialog = dialogRef.current;
    const focusables = dialog?.querySelectorAll(FOCUSABLE);
    const first = focusables && focusables.length > 0 ? focusables[0] : dialog;
    first?.focus();
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      if (!busy) onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusables = Array.from(dialog.querySelectorAll(FOCUSABLE));
    if (focusables.length === 0) {
      e.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey) {
      if (document.activeElement === first || document.activeElement === dialog) {
        e.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className="modal-backdrop"
      onKeyDown={onKeyDown}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        tabIndex={-1}
        className={`modal-dialog ${className}`.trim()}
      >
        {icon != null && (
          <div className="modal-icon">
            {icon}
          </div>
        )}
        <h3 className="modal-title" id={titleId}>
          {title}
        </h3>
        {children}
        {footer != null && <div className="modal-actions">{footer}</div>}
      </div>
    </div>
  );
}

export default Modal;
export { Modal };
