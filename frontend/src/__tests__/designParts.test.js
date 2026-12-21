import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import Section from '../components/Section';
import PageHeader from '../components/PageHeader';
import SkeletonStats from '../components/SkeletonStats';
import UnknownFigure from '../components/UnknownFigure';
import GpFigure from '../gpFigure';
import { copyText } from '../clipboard';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';

// The shared parts of design slices 7 and 10: one shape each, so every page
// that takes them reads the same.

describe('Section', () => {
  beforeEach(() => localStorage.clear());

  it.each([
    ['cards', '.card'],
    ['ledger', '.section--ledger'],
    ['panels', '.panel']
  ])('renders the %s layout in the layout’s own container, the same content inside', (layout, selector) => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
    const { container } = render(
      <LayoutProvider>
        <Section title="Invention alchemiser" action={<button type="button">Wiki</button>}>
          <p>The content</p>
        </Section>
      </LayoutProvider>
    );
    const region = container.querySelector(selector);
    expect(region).not.toBeNull();
    expect(within(region).getByText('The content')).toBeInTheDocument();
    expect(within(region).getByRole('button', { name: 'Wiki' })).toBeInTheDocument();
    expect(region.querySelector('.section-body')).not.toBeNull();
  });

  it('marks its body busy while the answer is being replaced', () => {
    const { container } = render(
      <LayoutProvider>
        <Section title="T" busy>
          <p>The content</p>
        </Section>
      </LayoutProvider>
    );
    expect(container.querySelector('.section-body')).toHaveAttribute('aria-busy', 'true');
  });
});

describe('PageHeader', () => {
  it('shows the title, the subtitle and the wiki line under it, with the actions at the right', () => {
    const { container } = render(
      <PageHeader
        title="My Methods"
        subtitle="What each makes an hour."
        attribution
        actions={
          <>
            <button type="button">Import from link</button>
            <button type="button" className="ds-btn--primary">
              New Method
            </button>
          </>
        }
      />
    );
    expect(screen.getByRole('heading', { level: 2, name: 'My Methods' })).toBeInTheDocument();
    expect(within(screen.getByRole('banner')).getByText('What each makes an hour.')).toBeInTheDocument();
    expect(screen.getByText('Data from the RuneScape Wiki')).toBeInTheDocument();
    const actions = container.querySelector('.page-actions');
    expect(within(actions).getAllByRole('button')).toHaveLength(2);
    // The licence line closes the heading: no actions after it.
    expect(container.querySelector('.page-heading .wiki-attribution')).not.toBeNull();
  });

  it('carries no licence line and no actions row unless asked', () => {
    const { container } = render(<PageHeader title="Bare" />);
    expect(screen.queryByText('Data from the RuneScape Wiki')).not.toBeInTheDocument();
    expect(container.querySelector('.page-actions')).toBeNull();
    expect(container.querySelector('.page-meta')).toBeNull();
    expect(screen.getByRole('heading', { level: 2, name: 'Bare' })).toBeInTheDocument();
  });

  it('holds the page\'s chips and status lines under the licence line, inside the heading', () => {
    const { container } = render(
      <PageHeader
        title="Shop Deals"
        subtitle="What buying in a shop and selling on the exchange nets."
        attribution
        meta={
          <>
            <span className="chip">Live · updated 12:04</span>
            <span>9 profitable shop deals</span>
          </>
        }
        actions={<button type="button">Harvest shop prices</button>}
      />
    );
    const meta = container.querySelector('.page-heading .page-meta');
    expect(meta).not.toBeNull();
    expect(within(meta).getByText('Live · updated 12:04')).toHaveClass('chip');
    expect(within(meta).getByText('9 profitable shop deals')).toBeInTheDocument();
    // The meta row closes the heading: the licence line stays above it.
    expect(container.querySelector('.page-heading .wiki-attribution').compareDocumentPosition(meta)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  });
});

describe('SkeletonStats', () => {
  it('is a status named by the page, shaped like the strip of Stats it replaces', () => {
    const { container } = render(<SkeletonStats count={3} label="Calculating profit" />);
    expect(screen.getByRole('status', { name: 'Calculating profit' })).toBeInTheDocument();
    const blocks = container.querySelectorAll('.skeleton-stat');
    expect(blocks).toHaveLength(3);
    for (const block of blocks) {
      expect(block).toHaveAttribute('aria-hidden', 'true');
      expect(block.querySelectorAll('.skeleton-line')).toHaveLength(3);
    }
  });
});

describe('UnknownFigure', () => {
  it('is the em dash in the muted ink, for a figure that is neither money nor a change', () => {
    const { container } = render(
      <p>
        <UnknownFigure />
      </p>
    );
    const dash = container.querySelector('.rs-figure--unknown');
    expect(dash).not.toBeNull();
    expect(dash).toHaveTextContent(/^—$/);
  });
});

describe('GpFigure', () => {
  it('writes money.js’s format inside the mono figure face, and an em dash for what it does not have', () => {
    const { container } = render(
      <ul>
        <li><GpFigure value={1042371} /></li>
        <li><GpFigure value={13900000} compact /></li>
        <li><GpFigure value={-1234} signed /></li>
        <li><GpFigure value={null} /></li>
        <li><GpFigure value={undefined} signed compact /></li>
      </ul>
    );
    const figures = [...container.querySelectorAll('.gp-figure')].map((node) => node.textContent);
    expect(figures).toEqual(['1,042,371 gp', '13.9m gp', '-1,234 gp', '—', '—']);
    expect(figures.some((text) => /0 gp|NaN/.test(text))).toBe(false);
  });
});

describe('copyText', () => {
  it('copies through the Clipboard API and says it did', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    expect(await copyText('rs')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('rs');
  });

  it('falls back to the legacy copy when the API is refused, and says so when that fails too', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
      configurable: true
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true });
    expect(await copyText('rs')).toBe(true);
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea')).toBeNull();

    execCommand.mockImplementation(() => {
      throw new Error('nope');
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await copyText('rs')).toBe(false);
    warn.mockRestore();
    error.mockRestore();
  });
});
