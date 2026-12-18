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

  it('cycles Tab and Shift+Tab inside the dialog', async () => {
    openWithFooter(vi.fn());
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const save = screen.getByRole('button', { name: 'Save' });
    expect(cancel).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(save).toHaveFocus();
    await userEvent.tab();
    expect(cancel).toHaveFocus();
    await userEvent.tab();
    expect(save).toHaveFocus();
    await userEvent.tab();
    expect(cancel).toHaveFocus();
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
});
