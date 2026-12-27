import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
    expect(screen.getByRole('dialog')).not.toHaveAttribute('aria-busy');
    unmount();
    expect(document.body.style.overflow).toBe('');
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

  it('sizes its frame: the default form, and a wider one for a form with tables in it', () => {
    const { unmount } = render(<Modal title="T" onClose={vi.fn()}><p>Body</p></Modal>);
    expect(screen.getByRole('dialog')).not.toHaveClass('modal-dialog--lg');
    unmount();
    render(<Modal title="T" size="lg" onClose={vi.fn()}><p>Body</p></Modal>);
    expect(screen.getByRole('dialog')).toHaveClass('modal-dialog', 'modal-dialog--lg');
  });
});
