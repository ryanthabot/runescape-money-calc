import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { XIcon } from './icons';

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

// The open dialogs, outermost first. Two Modals are DOM siblings - each
// renders into <body> - so one dialog's guards would read the other's as
// "outside" and the two would fight over focus: every yank answered by the
// other's yank, until the call stack gives out. Only the stack's topmost
// dialog enforces the guards; a dialog opened above yields, and the one
// beneath resumes when it closes.
const openDialogs = [];

function isTopmost(dialog) {
  return openDialogs[openDialogs.length - 1] === dialog;
}

// True while any modal dialog is open. The Ctrl+K palette reads it, so the
// search never opens above a dialog.
export function isModalOpen() {
  return openDialogs.length > 0;
}

// The page-behind-still lock is counted: two stacked dialogs each ask for it
// on mount and each release it on unmount, and the body goes still once and
// moves again only when the last one closes. Without the count, a dialog
// opened above one already open would capture 'hidden' - the first dialog's
// lock - as its own saved value, and both closing in one commit would leave
// the inner restore landing last, scroll-locking a page with no dialog on it.
let bodyLocks = 0;
let bodyOverflowBefore = '';
let bodyPaddingRightBefore = '';

function lockBodyScroll() {
  const { body, documentElement } = document;
  if (bodyLocks === 0) {
    bodyOverflowBefore = body.style.overflow;
    bodyPaddingRightBefore = body.style.paddingRight;
    const scrollbar = window.innerWidth - documentElement.clientWidth;
    body.style.overflow = 'hidden';
    if (scrollbar > 0) body.style.paddingRight = `${scrollbar}px`;
  }
  bodyLocks += 1;
}

function unlockBodyScroll() {
  if (bodyLocks === 0) return;
  bodyLocks -= 1;
  if (bodyLocks === 0) {
    const { body } = document;
    body.style.overflow = bodyOverflowBefore;
    body.style.paddingRight = bodyPaddingRightBefore;
  }
}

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
// When two dialogs are open - a confirm over a form - the topmost one owns
// focus, Escape and Tab, and nothing moves between the two: each renders
// into <body>, so one dialog's guards cannot tell the other's dialog from
// the page. A dialog opened above yields; when it closes, its opener - a
// control of the dialog beneath - takes focus again and that dialog's guards
// resume.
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
    openDialogs.push(dialog);
    const keepFocus = () => {
      if (dialog?.isConnected) focusTarget(dialog).focus();
    };
    keepFocus();
    // The keydown handler only sees keys that reach the dialog. Focus that
    // leaves it - taken by a script or by a page control - is pulled back
    // here, so Tab and Shift+Tab always start inside. Only the topmost
    // dialog enforces this: focus that lands anywhere outside the topmost
    // dialog - on the page, or in a dialog beneath - comes back to the
    // topmost one, and a dialog opened above yields until it closes.
    const onFocusIn = (event) => {
      if (!dialog || !isTopmost(dialog)) return;
      if (!dialog.contains(event.target)) keepFocus();
    };
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      const index = openDialogs.indexOf(dialog);
      if (index !== -1) openDialogs.splice(index, 1);
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  // A busy action disables the control that was just activated (save,
  // confirm, delete), and Chromium then drops focus to <body> without a
  // focusin. After any render that left focus on a disabled or detached
  // control, bring it back into the dialog - the topmost one only, for the
  // same reason as the focusin guard above.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !isTopmost(dialog)) return;
    const active = document.activeElement;
    if (!dialog.contains(active) || active.matches(':disabled')) focusTarget(dialog).focus();
  });

  // The page behind a dialog stays still: its scrollbar goes (the body takes
  // its width as padding, so nothing shifts) and comes back when the last
  // dialog closes. The lock is counted - see lockBodyScroll above.
  useEffect(() => {
    lockBodyScroll();
    return unlockBodyScroll;
  }, []);

  // Keys are arbitrated by the topmost dialog: a keydown that reaches a
  // dialog beneath the topmost one (its own guards would have pulled focus
  // into the topmost dialog first) must not close it or trap a Tab.
  const onKeyDown = (e) => {
    if (!isTopmost(dialogRef.current)) return;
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
        if (e.target === e.currentTarget && !busy) {
          // The default mousedown would move focus to <body> and blur the
          // trigger the close effect just restored (#1230), so it is
          // cancelled. Cancelling it also stops a selection drag's start;
          // a backdrop click selects nothing, so nothing else is lost.
          e.preventDefault();
          onClose();
        }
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
