import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import Card from '../components/Card';
import Chip from '../components/Chip';
import { DataStatusPlaceholder } from '../components/DataStatus';
import { Fieldset } from '../components/FormControls';
import Panel from '../components/Panel';
import Region from '../components/Region';
import RequirementChips from '../components/Requirements';
import Section from '../components/Section';
import PageHeader from '../components/PageHeader';
import PendingFigure from '../components/PendingFigure';
import SkeletonStats from '../components/SkeletonStats';
import UnknownFigure from '../components/UnknownFigure';
import GpFigure from '../gpFigure';
import { copyText } from '../clipboard';
import { LayoutProvider, LAYOUT_STORAGE_KEY } from '../context/LayoutContext';

// The shared parts of the design direction's slices: one shape each, so every
// page that takes them reads the same.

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

describe('Section hero', () => {
  beforeEach(() => localStorage.clear());

  it.each([
    ['cards', '.card--hero'],
    ['panels', '.panel--hero'],
    ['ledger', '.section--ledger']
  ])('is the tile that leads a page: the hero tile in %s', (layout, selector) => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
    const { container } = render(
      <LayoutProvider>
        <Section hero title="Instant buy">
          69,841 gp
        </Section>
      </LayoutProvider>
    );
    expect(container.querySelector(selector)).not.toBeNull();
    expect(within(container.querySelector(selector)).getByText('69,841 gp')).toBeInTheDocument();
  });

  it('is an ordinary section unless asked', () => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, 'cards');
    const { container } = render(
      <LayoutProvider>
        <Section title="Price history">Chart</Section>
      </LayoutProvider>
    );
    expect(container.querySelector('.card')).not.toHaveClass('card--hero');
  });
});

describe('Chip', () => {  it('is a press-button: pressed is said with aria-pressed, and a count rides at the end, in the name', () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <Chip meta={8} onClick={onClick}>
        Rares
      </Chip>
    );
    const chip = screen.getByRole('button', { name: 'Rares 8' });
    expect(chip).toHaveAttribute('aria-pressed', 'false');
    expect(chip).not.toHaveClass('is-pressed');
    expect(chip.querySelector('.rs-chip-meta')).toHaveTextContent('8');

    rerender(
      <Chip pressed meta={8} onClick={onClick}>
        Rares
      </Chip>
    );
    expect(screen.getByRole('button', { name: 'Rares 8' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Rares 8' })).toHaveClass('is-pressed');
  });

  it('carries no count slot without a figure', () => {
    render(<Chip>Nex</Chip>);
    const chip = screen.getByRole('button', { name: 'Nex' });
    expect(chip.querySelector('.rs-chip-meta')).toBeNull();
    expect(chip).toHaveClass('rs-chip');
  });
});

describe('Section fill', () => {
  beforeEach(() => localStorage.clear());

  it.each([
    ['cards', '.card'],
    ['ledger', '.section--ledger'],
    ['panels', '.panel']
  ])('marks the region that takes its parent’s height in %s, its body the part that scrolls', (layout, selector) => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
    const { container } = render(
      <LayoutProvider>
        <Section fill scroll title="Compare">
          <p>The content</p>
        </Section>
      </LayoutProvider>
    );
    const region = container.querySelector(selector);
    expect(region).toHaveClass('section--fill', 'section--scroll');
    expect(region.querySelector('.section-body')).toHaveTextContent('The content');
  });

  it('is an ordinary section unless asked', () => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, 'cards');
    const { container } = render(
      <LayoutProvider>
        <Section title="Price history">Chart</Section>
      </LayoutProvider>
    );
    const region = container.querySelector('.card');
    expect(region).not.toHaveClass('section--fill');
    expect(region).not.toHaveClass('section--scroll');
  });
});

describe('RequirementChips', () => {
  it('is one Badge per requirement, its type and its label, the label a wiki link when the API resolved one', () => {
    const { container } = render(
      <RequirementChips
        requirements={[
          { type: 'skill', label: 'Smithing 40', wiki: { title: 'Smithing', page_id: 1, url: 'https://runescape.wiki/w/Smithing' } },
          { type: 'quest', label: 'Family Crest', wiki: null }
        ]}
      />
    );
    const chips = [...container.querySelectorAll('.rs-requirements > li > .rs-badge')];
    expect(chips).toHaveLength(2);
    expect(chips[0]).toHaveTextContent(/^skill · Smithing 40$/);
    expect(chips[0]).toHaveClass('rs-badge--neutral');
    expect(within(chips[0]).getByRole('link', { name: 'Smithing 40' })).toHaveAttribute(
      'href',
      'https://runescape.wiki/w/Smithing'
    );
    expect(within(chips[0]).getByRole('link', { name: 'Smithing 40' })).toHaveAttribute('target', '_blank');
    expect(chips[1]).toHaveTextContent(/^quest · Family Crest$/);
    expect(chips[1].querySelectorAll('a')).toHaveLength(0);
  });

  it('renders nothing without a requirement', () => {
    const { container } = render(<RequirementChips requirements={[]} />);
    expect(container.querySelector('.rs-requirements')).toBeNull();
  });
});

describe('Region', () => {
  it('is a named band: a tracked label names it, with an optional kind badge and action', () => {
    render(
      <Region title="Trade averages" kind="reported trades" action={<span>Live · updated 12:04</span>} className="mine">
        <p>The strip</p>
      </Region>
    );
    const region = screen.getByRole('region', { name: 'Trade averages' });
    expect(region).toHaveClass('rs-region', 'mine');
    expect(within(region).getByRole('heading', { level: 3, name: 'Trade averages' })).toHaveClass('rs-region-title');
    expect(within(region).getByText('reported trades')).toHaveClass('rs-badge');
    expect(within(region).getByText('Live · updated 12:04')).toBeInTheDocument();
    expect(within(region).getByText('The strip')).toBeInTheDocument();
  });

  it('draws no frame of its own, and neither a kind nor an action unless asked', () => {
    const { container } = render(<Region title="Facts">The strip</Region>);
    const region = screen.getByRole('region', { name: 'Facts' });
    expect(region.querySelector('.rs-badge')).toBeNull();
    expect(region.querySelector('.rs-region-action')).toBeNull();
    expect(container.querySelector('.card, .panel')).toBeNull();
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

// The parts of slice 8 (docs/design/direction.md, section 6.19).
describe('PendingFigure', () => {
  it('is a figure’s place while its answer is out: the skeleton line, saying "Loading" and nothing else', () => {
    const { container } = render(
      <p>
        <PendingFigure />
      </p>
    );
    expect(screen.getByRole('img', { name: 'Loading' })).toBeInTheDocument();
    const bar = container.querySelector('.skeleton-line.rs-figure-pending');
    expect(bar).not.toBeNull();
    // Never a 0 standing in, and no text a screen reader would read twice.
    expect(bar).toHaveTextContent('');
    expect(bar).not.toHaveClass('rs-figure-pending--short');
  });

  it('has a short form for a small figure, and takes its own label', () => {
    const { container } = render(<PendingFigure short label="Loading kind" />);
    expect(screen.getByRole('img', { name: 'Loading kind' })).toHaveClass('rs-figure-pending--short');
    expect(container.querySelector('.rs-figure-pending--short')).not.toBeNull();
  });
});

describe('the row actions group', () => {
  it('is one row of the small buttons, a span with room for no label of its own', () => {
    const { container } = render(
      <span className="rs-row-actions">
        <button type="button" className="ds-btn ds-btn--sm">
          Edit
        </button>
        <button type="button" className="ds-btn ds-btn--sm">
          Remove
        </button>
      </span>
    );
    const group = container.querySelector('.rs-row-actions');
    expect(within(group).getAllByRole('button')).toHaveLength(2);
    expect(group.tagName).toBe('SPAN');
  });
});

// The parts of slice 6b (docs/design/direction.md, section 6.18): a caption
// under a region's title, the inline fieldset, and the silent chip shape.
describe('Panel and Card caption', () => {
  it('is one quiet line under the title, in the head beside the action, and never part of the heading\'s name', () => {
    const { container } = render(
      <Panel title="Live trade movers" caption="1-hour to 5-minute average" action={<span>the chip</span>}>
        <p>The rows</p>
      </Panel>
    );
    expect(screen.getByRole('heading', { level: 3, name: 'Live trade movers' })).toHaveClass('panel-title');
    expect(container.querySelector('.panel-head .panel-caption')).toHaveTextContent('1-hour to 5-minute average');
    expect(within(container.querySelector('.panel-head')).getByText('the chip')).toBeInTheDocument();
    expect(within(container.querySelector('.panel-body')).getByText('The rows')).toBeInTheDocument();
  });

  it('a card carries the same line in its own head', () => {
    const { container } = render(
      <Card title="Guide price movers" caption="First to latest stored guide price">
        <p>The rows</p>
      </Card>
    );
    expect(container.querySelector('.card-head .card-caption')).toHaveTextContent('First to latest stored guide price');
    expect(screen.getByRole('heading', { level: 3, name: 'Guide price movers' })).toBeInTheDocument();
  });

  it('draws no caption, and no heading wrapper, without one', () => {
    const { container } = render(
      <Panel title="Most traded">
        <p>The pills</p>
      </Panel>
    );
    expect(container.querySelector('.panel-caption')).toBeNull();
    expect(container.querySelector('.panel-head .panel-title')).toBeInTheDocument();
  });
});

describe('Section caption', () => {
  beforeEach(() => localStorage.clear());

  it.each([
    ['cards', '.card-caption'],
    ['panels', '.panel-caption'],
    ['ledger', '.section-ledger-caption']
  ])('is the same line under the title in %s, inside the region', (layout, selector) => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
    const { container } = render(
      <LayoutProvider>
        <Section title="Volume anomalies" caption="Last hour's trades vs the usual hour">
          <p>The rows</p>
        </Section>
      </LayoutProvider>
    );
    expect(container.querySelector(selector)).toHaveTextContent("Last hour's trades vs the usual hour");
    expect(screen.getByRole('heading', { level: 3, name: 'Volume anomalies' })).toBeInTheDocument();
    expect(within(container.querySelector('.section-body')).getByText('The rows')).toBeInTheDocument();
  });
});

describe('Fieldset inline', () => {
  it('leads the row of controls with its label, which names the group, and closes with its hint', () => {
    const { container } = render(
      <Fieldset inline label="Signals (any chosen)" hint="An item shows when it carries any chosen signal.">
        <button type="button">Surge</button>
        <button type="button">Dump</button>
      </Fieldset>
    );
    const group = screen.getByRole('group', { name: 'Signals (any chosen)' });
    expect(group).toHaveClass('ds-fieldset', 'ds-fieldset--inline');
    expect(container.querySelector('.ds-fieldset-head')).toBeNull();
    const children = [...group.children];
    expect(children[0]).toHaveClass('ds-fieldset-label');
    expect(children[0]).toHaveTextContent('Signals (any chosen)');
    expect(children.slice(1, 3).map((child) => child.textContent)).toEqual(['Surge', 'Dump']);
    expect(children[3]).toHaveClass('ds-fieldset-hint');
  });

  it('stands over its controls, with its action at the right, unless asked', () => {
    const { container } = render(
      <Fieldset label="Assumptions" action={<span>user-entered</span>}>
        <input aria-label="a control" />
      </Fieldset>
    );
    const group = screen.getByRole('group', { name: 'Assumptions' });
    expect(group).not.toHaveClass('ds-fieldset--inline');
    expect(within(container.querySelector('.ds-fieldset-head')).getByText('Assumptions')).toHaveClass('ds-fieldset-label');
    expect(within(container.querySelector('.ds-fieldset-action')).getByText('user-entered')).toBeInTheDocument();
    expect(within(group).getByRole('textbox')).toBeInTheDocument();
  });
});

describe('DataStatusPlaceholder', () => {
  it('is the chip\'s shape and says nothing: no status, no text', () => {
    const { container } = render(<DataStatusPlaceholder />);
    const placeholder = container.querySelector('.rs-data-status.rs-data-status--loading[aria-hidden="true"]');
    expect(placeholder).not.toBeNull();
    expect(placeholder).toHaveTextContent('');
    expect(placeholder.querySelector('.rs-data-status-skeleton')).not.toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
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
