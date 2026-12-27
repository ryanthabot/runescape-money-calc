import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ConfirmModal from '../components/ConfirmModal';
import Modal from '../components/Modal';

function openWithFooter(onClose, busy = false) {
  return render(
    <Modal
      title="Add a saved item"
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="button" onClick={onClose}>
            Save
          </button>
        </>
      }
    >
      <p>Body text</p>
    </Modal>
  );
}

describe('Modal', () => {
  it('is a modal dialog named by its title', () => {
    openWithFooter(vi.fn());
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleName('Add a saved item');
  });

  it('focuses the footer’s first control on open', () => {
    openWithFooter(vi.fn());
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  });

  it('focuses the dialog itself when there is no footer', () => {
    render(<Modal title="Bare" onClose={vi.fn()}><p>Body text</p></Modal>);
    expect(screen.getByRole('dialog')).toHaveFocus();
  });

  it('cycles Tab and Shift+Tab inside the dialog, close button included', async () => {
    openWithFooter(vi.fn());
    const close = screen.getByRole('button', { name: 'Close' });
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const save = screen.getByRole('button', { name: 'Save' });
    expect(cancel).toHaveFocus();
    // Backwards: Cancel -> the close button -> wraps to the last control.
    await userEvent.tab({ shift: true });
    expect(close).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(save).toHaveFocus();
    // Forwards: Save -> wraps to the close button -> Cancel -> Save.
    await userEvent.tab();
    expect(close).toHaveFocus();
    await userEvent.tab();
    expect(cancel).toHaveFocus();
    await userEvent.tab();
    expect(save).toHaveFocus();
    await userEvent.tab();
    expect(close).toHaveFocus();
  });

  it('pulls focus back inside when something outside the dialog takes it', () => {
    render(
      <>
        <button type="button">Page action</button>
        <Modal
          title="T"
          onClose={vi.fn()}
          footer={<button type="button">Save</button>}
        >
          <p>Body text</p>
        </Modal>
      </>
    );
    const outside = screen.getByRole('button', { name: 'Page action' });
    outside.focus();
    expect(outside).not.toHaveFocus();
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement);
  });

  it('moves focus inside when the focused control is disabled, so Tab cannot escape', async () => {
    function Harness({ busy }) {
      return (
        <>
          <button type="button">Page action</button>
          <Modal
            title="T"
            onClose={vi.fn()}
            busy={busy}
            footer={
              <button type="button" disabled={busy}>
                Save
              </button>
            }
          >
            <p>Body text</p>
          </Modal>
        </>
      );
    }
    const { rerender } = render(<Harness busy={false} />);
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toHaveFocus();
    rerender(<Harness busy />);
    expect(save).not.toHaveFocus();
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement);
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Page action' })).not.toHaveFocus();
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement);
  });

  it('renders into the document body, not where it was opened', () => {
    const page = document.createElement('div');
    document.body.appendChild(page);
    const { unmount } = render(
      <div>
        <button type="button">Opener</button>
        <Modal title="T" onClose={vi.fn()}>
          <p>Body text</p>
        </Modal>
      </div>,
      { container: page }
    );
    const backdrop = screen.getByRole('dialog').closest('.modal-backdrop');
    expect(backdrop.parentElement).toBe(document.body);
    expect(page).not.toContainElement(backdrop);
    unmount();
    page.remove();
  });

  it('closes from the close button, which is disabled while busy', async () => {
    const onClose = vi.fn();
    const { unmount } = openWithFooter(onClose);
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();

    openWithFooter(onClose, true);
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('can leave the close button out, as a confirm dialog does', () => {
    render(
      <Modal title="T" onClose={vi.fn()} closeButton={false}>
        <p>Body text</p>
      </Modal>
    );
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
  });

  it('keeps the page behind it still, and gives its scroll back on close', () => {
    const { unmount } = openWithFooter(vi.fn());
    expect(document.body.style.overflow).toBe('hidden');
    // The body takes the scrollbar's width as padding, so nothing shifts
    // when the scrollbar goes.
    const scrollbar = window.innerWidth - document.documentElement.clientWidth;
    expect(document.body.style.paddingRight).toBe(`${scrollbar}px`);
    expect(screen.getByRole('dialog')).not.toHaveAttribute('aria-busy');
    unmount();
    expect(document.body.style.overflow).toBe('');
    expect(document.body.style.paddingRight).toBe('');
  });

  it('tells assistive technology while it is busy', () => {
    openWithFooter(vi.fn(), true);
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'true');
  });

  it('closes on Escape and on a backdrop click', async () => {
    const onClose = vi.fn();
    openWithFooter(onClose);
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(screen.getByRole('dialog').closest('.modal-backdrop'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('ignores Escape and backdrop clicks while busy', async () => {
    const onClose = vi.fn();
    openWithFooter(onClose, true);
    await userEvent.keyboard('{Escape}');
    fireEvent.mouseDown(screen.getByRole('dialog').closest('.modal-backdrop'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('does not close on a click inside the dialog', () => {
    const onClose = vi.fn();
    openWithFooter(onClose);
    fireEvent.mouseDown(screen.getByText('Body text'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('returns focus to the element that had it on close', () => {
    function Harness({ open }) {
      return (
        <>
          <button type="button">Opener</button>
          {open && <Modal title="T" onClose={vi.fn()}><p>Body text</p></Modal>}
        </>
      );
    }
    const { rerender } = render(<Harness open={false} />);
    const opener = screen.getByRole('button', { name: 'Opener' });
    opener.focus();
    rerender(<Harness open />);
    expect(screen.getByRole('dialog')).toHaveFocus();
    rerender(<Harness open={false} />);
    expect(opener).toHaveFocus();
  });

  it('a backdrop close leaves the focus on the trigger it was restored to', async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Opener</button>
          {open && <Modal title="T" onClose={() => setOpen(false)}><p>Body text</p></Modal>}
        </>
      );
    }
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Opener' }));
    expect(screen.getByRole('dialog')).toHaveFocus();

    await user.click(screen.getByRole('dialog').closest('.modal-backdrop'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // A real mousedown's default action would move focus onto the backdrop -
    // nowhere, so <body> - blurring the trigger the close effect just
    // restored. It must not: Tab then continues from the trigger, not from
    // the top of the document.
    expect(screen.getByRole('button', { name: 'Opener' })).toHaveFocus();
  });

  it('sizes its frame: the default form, and a wider one for a form with tables in it', () => {
    const { unmount } = render(<Modal title="T" onClose={vi.fn()}><p>Body</p></Modal>);
    expect(screen.getByRole('dialog')).not.toHaveClass('modal-dialog--lg');
    unmount();
    render(<Modal title="T" size="lg" onClose={vi.fn()}><p>Body</p></Modal>);
    expect(screen.getByRole('dialog')).toHaveClass('modal-dialog', 'modal-dialog--lg');
  });
});

// Two Modals are DOM siblings: each renders into <body>, so one dialog's
// guards would read the other's dialog as "outside". Without the topmost
// check the two focusin handlers answer each other's yanks - every yank into
// one dialog is answered by the other yanking back, and the exchange only
// ends when the call stack gives out (a RangeError) or an accidental
// already-focused no-op breaks it. These tests keep that fight observable
// but bounded: a cap on the focus moves the guards may make (past the cap,
// focus() stops moving focus, no new focusin fires, the fight starves) and a
// count of the focusin events they exchange. The fixed guards move focus a
// handful of times and never reach the cap; the unfixed ones ping-pong into
// it, which the count catches even when the last yank happens to leave focus
// in the right place.
const FIGHT_STARVATION_BUDGET = 32;
const QUIET_FOCUSINS = 10; // what a fixed dialog needs for its own moves

async function inBoundedFocusHarness(run) {
  const realFocus = HTMLElement.prototype.focus;
  const focusins = [];
  const countFocusIn = (event) => focusins.push(event.target);
  let used = 0;
  HTMLElement.prototype.focus = function budgetedFocus(...args) {
    used += 1;
    if (used > FIGHT_STARVATION_BUDGET) return undefined;
    return realFocus.apply(this, args);
  };
  document.addEventListener('focusin', countFocusIn);
  try {
    await run({ focusins, moves: () => used });
    // The guards must not have been fighting: a fixed dialog makes only its
    // own handful of focus moves.
    expect(focusins.length).toBeLessThan(QUIET_FOCUSINS);
  } finally {
    document.removeEventListener('focusin', countFocusIn);
    HTMLElement.prototype.focus = realFocus;
  }
}

describe('Modal stacked dialogs', () => {
  // Both dialogs open from one render, the confirm-like one last (topmost).
  function TwoOpenDialogs({ outerBusy = false }) {
    return (
      <>
        <button type="button">Page action</button>
        <Modal
          title="Trade item"
          onClose={vi.fn()}
          busy={outerBusy}
          footer={<button type="button">Outer save</button>}
        >
          <p>Outer body</p>
        </Modal>
        <Modal
          title="Confirm the trade"
          onClose={vi.fn()}
          footer={
            <>
              <button type="button">Inner cancel</button>
              <button type="button">Inner confirm</button>
            </>
          }
        >
          <p>Inner body</p>
        </Modal>
      </>
    );
  }

  const outerDialog = () => screen.getByRole('dialog', { name: 'Trade item' });
  const innerDialog = () => screen.getByRole('dialog', { name: 'Confirm the trade' });

  it('focus starts in the topmost dialog, not the one beneath', async () => {
    await inBoundedFocusHarness(() => {
      render(<TwoOpenDialogs />);
      expect(screen.getByRole('button', { name: 'Inner cancel' })).toHaveFocus();
      expect(screen.getByRole('button', { name: 'Outer save' })).not.toHaveFocus();
    });
  });

  it('focus that lands outside is pulled into the topmost dialog', async () => {
    await inBoundedFocusHarness(() => {
      render(<TwoOpenDialogs />);
      screen.getByRole('button', { name: 'Page action' }).focus();
      expect(innerDialog()).toContainElement(document.activeElement);
      expect(screen.getByRole('button', { name: 'Inner cancel' })).toHaveFocus();
    });
  });

  it('focus that lands in the dialog beneath is pulled into the topmost one', async () => {
    await inBoundedFocusHarness(() => {
      render(<TwoOpenDialogs />);
      screen.getByRole('button', { name: 'Outer save' }).focus();
      expect(innerDialog()).toContainElement(document.activeElement);
      expect(screen.getByRole('button', { name: 'Inner cancel' })).toHaveFocus();
      expect(screen.getByRole('button', { name: 'Outer save' })).not.toHaveFocus();
    });
  });

  it('Tab and Shift+Tab cycle inside the topmost dialog only', async () => {
    await inBoundedFocusHarness(async () => {
      render(<TwoOpenDialogs />);
      const innerCancel = screen.getByRole('button', { name: 'Inner cancel' });
      const innerConfirm = screen.getByRole('button', { name: 'Inner confirm' });
      const innerClose = innerDialog().querySelector('.modal-close');
      expect(innerCancel).toHaveFocus();
      // Forward from the middle footer control to the last, then wrap to the
      // dialog's first control (the close button).
      await userEvent.tab();
      expect(innerConfirm).toHaveFocus();
      await userEvent.tab();
      expect(innerClose).toHaveFocus();
      // Backwards from the first footer control is the close button; from the
      // close button it wraps to the last control.
      await userEvent.tab({ shift: true });
      expect(innerConfirm).toHaveFocus();
      await userEvent.tab({ shift: true });
      expect(innerCancel).toHaveFocus();
      expect(screen.getByRole('button', { name: 'Outer save' })).not.toHaveFocus();
      expect(screen.getByRole('button', { name: 'Page action' })).not.toHaveFocus();
    });
  });

  it('a rerender of the dialog beneath does not steal focus from the topmost one', async () => {
    await inBoundedFocusHarness(({ moves }) => {
      const { rerender } = render(<TwoOpenDialogs />);
      expect(screen.getByRole('button', { name: 'Inner cancel' })).toHaveFocus();
      const movesAtRest = moves();
      // Any render of the outer dialog runs its disabled-control restore; it
      // must skip while another dialog sits above it - not even one focus
      // move, which the restore of the topmost dialog could only answer.
      rerender(<TwoOpenDialogs outerBusy />);
      expect(moves()).toBe(movesAtRest);
      expect(screen.getByRole('button', { name: 'Inner cancel' })).toHaveFocus();
      rerender(<TwoOpenDialogs />);
      expect(moves()).toBe(movesAtRest);
      expect(screen.getByRole('button', { name: 'Inner cancel' })).toHaveFocus();
    });
  });

  // The reachable way to get two dialogs: a confirm over an open dialog, the
  // wrapper being the same Modal component.
  function ConfirmOverDialog() {
    const [confirmOpen, setConfirmOpen] = useState(false);
    return (
      <>
        <button type="button">Page action</button>
        <Modal
          title="Trade item"
          onClose={vi.fn()}
          footer={
            <>
              <button type="button" onClick={() => setConfirmOpen(true)}>
                Open confirm
              </button>
              <button type="button">Outer save</button>
            </>
          }
        >
          <p>Outer body</p>
        </Modal>
        {confirmOpen && (
          <ConfirmModal
            title="Confirm the trade"
            message="This cannot be undone."
            confirmLabel="Confirm"
            cancelLabel="Inner cancel"
            onConfirm={() => setConfirmOpen(false)}
            onCancel={() => setConfirmOpen(false)}
          />
        )}
      </>
    );
  }

  it('a ConfirmModal opened above yields focus to nobody and keeps it', async () => {
    await inBoundedFocusHarness(async () => {
      render(<ConfirmOverDialog />);
      expect(screen.getByRole('button', { name: 'Open confirm' })).toHaveFocus();
      await userEvent.click(screen.getByRole('button', { name: 'Open confirm' }));
      expect(screen.getByRole('alertdialog', { name: 'Confirm the trade' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Inner cancel' })).toHaveFocus();
      // Something outside - the page, or the dialog beneath - cannot take focus.
      screen.getByRole('button', { name: 'Page action' }).focus();
      expect(screen.getByRole('alertdialog')).toContainElement(document.activeElement);
      screen.getByRole('button', { name: 'Outer save' }).focus();
      expect(screen.getByRole('alertdialog')).toContainElement(document.activeElement);
      expect(screen.getByRole('button', { name: 'Inner cancel' })).toHaveFocus();
    });
  });

  it('closing the dialog above hands focus back and the one beneath resumes', async () => {
    await inBoundedFocusHarness(async () => {
      render(<ConfirmOverDialog />);
      await userEvent.click(screen.getByRole('button', { name: 'Open confirm' }));
      expect(screen.getByRole('button', { name: 'Inner cancel' })).toHaveFocus();
      await userEvent.keyboard('{Escape}');
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      // The confirm's opener - a control of the dialog beneath - has focus
      // again, and that dialog's guard works once more.
      expect(screen.getByRole('button', { name: 'Open confirm' })).toHaveFocus();
      screen.getByRole('button', { name: 'Page action' }).focus();
      expect(outerDialog()).toContainElement(document.activeElement);
    });
  });

  // Rendered inside the outer Modal's children, the confirm portals to
  // <body> but stays a React descendant of the outer dialog, so its Escape
  // would bubble to the outer dialog's keydown handler too. Keys stay with
  // the topmost dialog: one Escape closes the confirm only.
  it('Escape in a confirm nested in the dialog it guards closes only the confirm', async () => {
    await inBoundedFocusHarness(async () => {
      const onOuterClose = vi.fn();
      function NestedConfirm() {
        const [confirmOpen, setConfirmOpen] = useState(false);
        return (
          <>
            <button type="button">Page action</button>
            <Modal
              title="Trade item"
              onClose={onOuterClose}
              footer={
                <button type="button" onClick={() => setConfirmOpen(true)}>
                  Open confirm
                </button>
              }
            >
              {confirmOpen && (
                <ConfirmModal
                  title="Confirm the trade"
                  message="This cannot be undone."
                  confirmLabel="Confirm"
                  cancelLabel="Inner cancel"
                  onConfirm={() => setConfirmOpen(false)}
                  onCancel={() => setConfirmOpen(false)}
                />
              )}
            </Modal>
          </>
        );
      }
      render(<NestedConfirm />);
      await userEvent.click(screen.getByRole('button', { name: 'Open confirm' }));
      expect(screen.getByRole('alertdialog', { name: 'Confirm the trade' })).toBeInTheDocument();
      await userEvent.keyboard('{Escape}');
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(screen.getByRole('dialog', { name: 'Trade item' })).toBeInTheDocument();
      expect(onOuterClose).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Open confirm' })).toHaveFocus();
    });
  });

  // The page-behind-still lock is counted: however many dialogs are open, the
  // body goes still once and moves again only when the last one closes. A
  // dialog opened above one already open sees 'hidden' on the body - the
  // first dialog's lock - and must not take it as its own saved value: closing
  // both in one commit then leaves the inner restore landing last, putting
  // 'hidden' and the first dialog's scrollbar padding back on a page that
  // should be free again.
  function StackedDialogs({ outer, inner }) {
    return (
      <>
        {outer && <Modal title="Trade item" onClose={vi.fn()}><p>Outer body</p></Modal>}
        {inner && <Modal title="Confirm the trade" onClose={vi.fn()}><p>Inner body</p></Modal>}
      </>
    );
  }

  it('frees the page scroll when two dialogs opened together close in one commit', () => {
    const { rerender } = render(<StackedDialogs outer inner />);
    expect(document.body.style.overflow).toBe('hidden');
    rerender(<StackedDialogs outer={false} inner={false} />);
    expect(document.body.style.overflow).toBe('');
    expect(document.body.style.paddingRight).toBe('');
  });

  it('frees the page scroll when a confirm opened above closes with its dialog in one commit', () => {
    const { rerender } = render(<StackedDialogs outer />);
    expect(document.body.style.overflow).toBe('hidden');
    rerender(<StackedDialogs outer inner />);
    expect(document.body.style.overflow).toBe('hidden');
    // The confirm closing alone must not free the page: the dialog beneath
    // still holds the lock.
    rerender(<StackedDialogs outer inner={false} />);
    expect(document.body.style.overflow).toBe('hidden');
    rerender(<StackedDialogs outer={false} inner={false} />);
    expect(document.body.style.overflow).toBe('');
    expect(document.body.style.paddingRight).toBe('');
  });
});
