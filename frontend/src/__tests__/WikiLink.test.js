import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import WikiLink from '../components/WikiLink';

const WIKI_URL = 'https://runescape.wiki/w/Abyssal%20whip';

describe('WikiLink', () => {
  it('renders the agreed text with external-link attributes', () => {
    render(<WikiLink href={WIKI_URL} />);

    const link = screen.getByRole('link', { name: 'View on wiki' });
    expect(link).toHaveTextContent('View on wiki');
    expect(link).toHaveAttribute('href', WIKI_URL);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('renders nothing without a URL', () => {
    const { container } = render(<WikiLink />);

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('renders nothing for an empty URL', () => {
    const { container } = render(<WikiLink href="" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('accepts an optional label for a second link on the same view', () => {
    render(<WikiLink href={WIKI_URL} label="View this shop on wiki" />);
    expect(screen.getByRole('link', { name: 'View this shop on wiki' })).toBeInTheDocument();
  });
});
