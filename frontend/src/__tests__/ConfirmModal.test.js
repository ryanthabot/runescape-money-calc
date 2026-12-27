import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ConfirmModal from '../components/ConfirmModal';

describe('ConfirmModal', () => {
  it('renders the title, message and button labels', () => {
    render(
      <ConfirmModal
        title="Delete item?"
        message="This cannot be undone."
        confirmLabel="Delete"
        cancelLabel="Keep"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText('Delete item?')).toBeInTheDocument();
    expect(screen.getByText('This cannot be undone.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep' })).toBeInTheDocument();
  });

  it('calls onConfirm when the confirm button is clicked', async () => {
    const onConfirm = vi.fn();
    render(<ConfirmModal onConfirm={onConfirm} onCancel={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('calls onCancel when the cancel button is clicked', async () => {
    const onCancel = vi.fn();
    render(<ConfirmModal onConfirm={vi.fn()} onCancel={onCancel} />);
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('cancels on Escape', async () => {
    const onCancel = vi.fn();
    render(<ConfirmModal onConfirm={vi.fn()} onCancel={onCancel} />);
    await userEvent.keyboard('{Escape}');
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('keeps focus inside when the confirm action goes busy, and Tab never leaves', async () => {
    function Harness({ busy }) {
      return (
        <>
          <button type="button">Page action</button>
          <ConfirmModal
            busy={busy}
            busyLabel="Saving…"
            onConfirm={vi.fn()}
            onCancel={vi.fn()}
          />
        </>
      );
    }
    const { rerender } = render(<Harness busy={false} />);
    const confirm = screen.getByRole('button', { name: 'Delete' });
    confirm.focus();
    rerender(<Harness busy />);
    expect(confirm).not.toHaveFocus();
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toContainElement(document.activeElement);
    for (let press = 0; press < 4; press += 1) {
      await userEvent.tab({ shift: press % 2 === 1 });
      expect(dialog).toContainElement(document.activeElement);
      expect(screen.getByRole('button', { name: 'Page action' })).not.toHaveFocus();
    }
  });

  it('disables confirm and ignores Escape while busy', async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ConfirmModal busy busyLabel="Saving…" onConfirm={onConfirm} onCancel={onCancel} />
    );
    const confirm = screen.getByRole('button', { name: 'Saving…' });
    expect(confirm).toBeDisabled();
    await userEvent.click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();
    await userEvent.keyboard('{Escape}');
    expect(onCancel).not.toHaveBeenCalled();
  });
});
