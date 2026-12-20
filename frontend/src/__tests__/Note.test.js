import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import Note from '../components/Note';
import { ClockIcon } from '../components/icons';

describe('Note', () => {
  it('is a quiet line with its text and no icon unless one is given', () => {
    const { container } = render(<Note>Price history builds up while the app runs.</Note>);
    const note = container.querySelector('p.rs-note');
    expect(note).toHaveTextContent(/^Price history builds up while the app runs\.$/);
    expect(note.querySelector('.rs-note-icon')).toBeNull();
    // Not an alert: nothing went wrong, and the reader is not interrupted.
    expect(note).not.toHaveAttribute('role');
  });

  it('carries an icon from the SVG set beside the text', () => {
    const { container } = render(<Note icon={<ClockIcon size={16} />}>A couple of days.</Note>);
    const icon = container.querySelector('.rs-note-icon');
    expect(icon).not.toBeNull();
    expect(icon.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('A couple of days.')).toBeInTheDocument();
  });

  it('passes a role and a class through, for work in progress', () => {
    const { container } = render(
      <Note className="screener-history" role="status" icon={<span className="loading-spinner" />}>
        Building price history.
      </Note>
    );
    const note = container.querySelector('p.rs-note');
    expect(note).toHaveClass('rs-note', 'screener-history');
    expect(note).toHaveAttribute('role', 'status');
    expect(note.querySelector('.loading-spinner')).toBeInTheDocument();
  });
});
