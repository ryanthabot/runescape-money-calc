import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { XIcon } from './icons';

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Where focus goes when the dialog needs it: the footer's first enabled
// control (Cancel in a confirm dialog), else the dialog itself.
function focusTarget(dialog) {
  return dialog.querySelector('.modal-actions')?.querySelector(FOCUSABLE) ?? dialog;
}

// The shared dialog: a dimmed window, a frame with a head, a body that scrolls
// and a row of actions. Escape or a click on the backdrop closes it (never
// while busy), focus starts on the footer's first control — or the dialog
// itself when there is no footer — and Tab and Shift+Tab cycle inside: focus
// that leaves the dialog, or stays on a control a busy action just disabled,
// is brought back. Closing hands focus back to the element that had it.
// ConfirmModal is its danger wrapper (everything centred, no close button, a
// red action).
//
// It renders into <body>, not where it was opened: a page root keeps a
// transform after its entrance animation (Dashboard.css, page-rise), and a
// transformed ancestor is the containing block of anything fixed inside it,
// which would pin the backdrop to the page box instead of the window.
//
// `size` picks the frame's width: `md` (the default) is a form, `sm` a
// question (ConfirmModal's), `lg` a form with tables in it.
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
  closeButton = true,
  closeLabel = 'Close',
  size = 'md',
}) {
  const titleId = useId();
  const dialogRef = useRef(null);

  useEffect(() => {
    const opener = document.activeElement;
    const dialog = dialogRef.current;
    const keepFocus = () => {
      if (dialog?.isConnected) focusTarget(dialog).focus();
    };
    keepFocus();
    // The keydown handler only sees keys that reach the dialog. Focus that
    // leaves it - taken by a script or by a page control - is pulled back
    // here, so Tab and Shift+Tab always start inside.
    const onFocusIn = (event) => {
      if (dialog && !dialog.contains(event.target)) keepFocus();
    };
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  // A busy action disables the control that was just activated (save,
  // confirm, delete), and Chromium then drops focus to <body> without a
  // focusin. After any render that left focus on a disabled or detached
  // control, bring it back into the dialog.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const active = document.activeElement;
    if (!dialog.contains(active) || active.matches(':disabled')) focusTarget(dialog).focus();
  });

  // The page behind a dialog stays still: its scrollbar goes (the body takes
  // its width as padding, so nothing shifts) and comes back on close.
  useEffect(() => {
    const { body, documentElement } = document;
    const { overflow, paddingRight } = body.style;
    const scrollbar = window.innerWidth - documentElement.clientWidth;
    body.style.overflow = 'hidden';
    if (scrollbar > 0) body.style.paddingRight = `${scrollbar}px`;
    return () => {
      body.style.overflow = overflow;
      body.style.paddingRight = paddingRight;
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

  return createPortal(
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
        aria-busy={busy || undefined}
        tabIndex={-1}
        className={['modal-dialog', size !== 'md' && `modal-dialog--${size}`, className]
          .filter(Boolean)
          .join(' ')}
      >
        <div className="modal-head">
          {icon != null && <span className="modal-icon">{icon}</span>}
          <h2 className="modal-title" id={titleId}>
            {title}
          </h2>
          {closeButton && (
            <button
              type="button"
              className="modal-close"
              aria-label={closeLabel}
              disabled={busy}
              onClick={onClose}
            >
              <XIcon size={16} />
            </button>
          )}
        </div>
        {children != null && <div className="modal-body">{children}</div>}
        {footer != null && <div className="modal-actions">{footer}</div>}
      </div>
    </div>,
    document.body
  );
}

export default Modal;
export { Modal };
