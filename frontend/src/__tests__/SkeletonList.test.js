import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import SkeletonList from '../components/SkeletonList';

describe('SkeletonList', () => {
  it('renders a status region named "Loading…" with 6 rows by default', () => {
    render(<SkeletonList />);
    const status = screen.getByRole('status', { name: 'Loading…' });
    expect(status).toBeInTheDocument();
    expect([...status.children]).toHaveLength(6);
  });

  it('uses the label prop as the status accessible name', () => {
    render(<SkeletonList label="Loading saved items…" />);
    expect(screen.getByRole('status', { name: 'Loading saved items…' })).toBeInTheDocument();
  });

  it('renders one row per `rows`', () => {
    render(<SkeletonList rows={3} />);
    expect([...screen.getByRole('status').children]).toHaveLength(3);
  });

  it('hides every row from assistive technology', () => {
    render(<SkeletonList rows={2} />);
    const rows = [...screen.getByRole('status').children];
    expect(rows.length).toBeGreaterThan(0);
    rows.forEach((row) => expect(row).toHaveAttribute('aria-hidden', 'true'));
  });
});
