import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import EmptyState from '../components/EmptyState';

describe('EmptyState', () => {
  it('renders the title and hint', () => {
    render(<EmptyState title="Nothing saved" hint="Save an item to see it here." />);
    expect(screen.getByRole('heading', { name: 'Nothing saved' })).toBeInTheDocument();
    expect(screen.getByText('Save an item to see it here.')).toBeInTheDocument();
  });

  it('renders the action only when both a label and a handler are given', () => {
    const { rerender } = render(<EmptyState title="A" actionLabel="Search" />);
    expect(screen.queryByRole('button', { name: 'Search' })).not.toBeInTheDocument();

    rerender(<EmptyState title="A" onAction={vi.fn()} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();

    rerender(<EmptyState title="A" actionLabel="Search" onAction={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Search' })).toBeInTheDocument();
  });

  it('calls the action handler when clicked', async () => {
    const onAction = vi.fn();
    render(<EmptyState title="A" actionLabel="Search" onAction={onAction} />);
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it('renders children after the hint', () => {
    render(
      <EmptyState title="A" hint="B">
        <p>Extra content</p>
      </EmptyState>
    );
    expect(screen.getByText('Extra content')).toBeInTheDocument();
  });
});
