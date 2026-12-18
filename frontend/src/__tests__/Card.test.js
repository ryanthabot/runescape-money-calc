import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

import Card from '../components/Card';

describe('Card', () => {
  it('renders title, action and body', () => {
    const onAction = vi.fn();
    render(
      <Card title="Title" action={<button onClick={onAction}>Action</button>} className="mine">
        Body
      </Card>
    );
    expect(screen.getByText('Title')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Action' })).toBeInTheDocument();
    expect(screen.getByText('Body')).toBeInTheDocument();
    expect(screen.getByText('Title').closest('.card')).toHaveClass('mine');
  });

  it('carries card--hero and only that variant class', () => {
    render(<Card hero title="Hero">Body</Card>);
    const card = screen.getByText('Hero').closest('.card');
    expect(card).toHaveClass('card--hero');
    expect(card).not.toHaveClass('card-hero');
    expect(card).not.toHaveClass('hero');
  });

  it('ignores the dropped body, variant and actionLabel aliases', () => {
    render(
      <Card title="Title" variant="hero" body="Stale body" actionLabel="Go" onAction={() => {}}>
        Real body
      </Card>
    );
    expect(screen.queryByText('Stale body')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Go' })).toBeNull();
    expect(screen.getByText('Real body')).toBeInTheDocument();
    expect(screen.getByText('Title').closest('.card')).not.toHaveClass('card--hero');
  });
});
