import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import Badge from '../components/Badge';

describe('Badge', () => {
  it('renders its variant and text', () => {
    render(<Badge variant="success">+1.2k</Badge>);
    const el = screen.getByText('+1.2k');
    expect(el).toBeInTheDocument();
    expect(el).toHaveClass('rs-badge--success');
    expect(el).not.toHaveClass('badge');
    expect(el).not.toHaveClass('ds-badge');
    expect(el).not.toHaveClass('ds-badge--success');
    expect(el).toHaveAttribute('data-variant', 'success');
  });

  it('defaults to neutral', () => {
    render(<Badge>neutral</Badge>);
    expect(screen.getByText('neutral')).toHaveClass('rs-badge--neutral');
  });

  it('forwards the attributes it is given, so a badge can carry its own description', () => {
    render(
      <>
        <Badge aria-describedby="why-flagged">flagged</Badge>
        <p id="why-flagged">The reason it is flagged.</p>
      </>
    );
    const badge = screen.getByText('flagged');
    expect(badge).toHaveAttribute('aria-describedby', 'why-flagged');
    expect(badge).toHaveAccessibleDescription('The reason it is flagged.');
  });
});