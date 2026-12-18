import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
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

  it('renders nothing for a non-wiki href', () => {
    for (const href of ['javascript:alert(1)', 'https://example.com/x']) {
      const { container } = render(<WikiLink href={href} />);
      expect(container).toBeEmptyDOMElement();
    }
  });

  it('accepts an optional label for a second link on the same view', () => {
    render(<WikiLink href={WIKI_URL} label="View this shop on wiki" />);
    expect(screen.getByRole('link', { name: 'View this shop on wiki' })).toBeInTheDocument();
  });

  it('shows the external-link icon by default', () => {
    const { container } = render(<WikiLink href={WIKI_URL} />);
    expect(container.querySelector('.wiki-link-icon')).not.toBeNull();
  });

  it('hides the icon with showIcon={false}', () => {
    const { container } = render(<WikiLink href={WIKI_URL} showIcon={false} />);
    expect(container.querySelector('.wiki-link-icon')).toBeNull();
  });

  it('calls onClick with the click event', () => {
    const onClick = vi.fn();
    render(<WikiLink href={WIKI_URL} onClick={onClick} />);

    fireEvent.click(screen.getByRole('link', { name: 'View on wiki' }));

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick.mock.calls[0][0].type).toBe('click');
  });
});
