import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import RankedList, { FromTo } from '../components/RankedList';
import Change from '../components/Change';

// The ranked list: a row per item, and the row is a link to the item's page,
// with the figure the list ranks by and the figure that explains it
// (docs/design/direction.md, section 6.18).

const ENTRY = {
  id: 4151,
  name: 'Abyssal whip',
  icon: null,
  leading: <Change percent={26.95} />,
  support: <FromTo from={1200000} to={1523456} />,
  detail: 'Abyssal whip: 1.2m gp on 14 Dec to 1.52m gp on 19 Dec — +27.0% over 6 stored days.'
};

const ENTRY_NAME = 'Abyssal whip +27.0% 1.2m to 1.52m gp';

const renderList = (element) => render(<MemoryRouter>{element}</MemoryRouter>);

describe('RankedList', () => {
  it("is a list whose every row is a link to the item's own page, the item at the left and the two figures at the right", () => {
    const { container } = renderList(<RankedList entries={[ENTRY, { ...ENTRY, id: 53, name: 'Headless shaft' }]} />);

    const list = container.querySelector('ul.rs-ranked');
    expect(list).toBeInTheDocument();
    const rows = list.querySelectorAll('li.rs-ranked-item > a.rs-ranked-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute('href', '/search?item=4151');
    expect(rows[1]).toHaveAttribute('href', '/search?item=53');
    // The row's tooltip is its figures in full.
    expect(rows[0]).toHaveAttribute('title', ENTRY.detail);
    expect(within(rows[0]).getByText('Abyssal whip')).toHaveClass('rs-ranked-name');
    expect(rows[0].querySelector('.rs-ranked-icon')).not.toBeNull();
    expect(rows[0].querySelector('.rs-ranked-leading .rs-change')).toHaveTextContent('+27.0%');
    expect(rows[0].querySelector('.rs-ranked-support .rs-money')).toHaveTextContent('1.2m');
  });
  it('names a row as its visible text, in words: the item, its figure, and one price "to" another', () => {
    renderList(<RankedList entries={[ENTRY]} />);
    // The name is the content (WCAG 2.5.3): no label of its own, and the
    // parts never run together.
    const link = screen.getByRole('link');
    expect(link).toHaveAccessibleName(ENTRY_NAME);
    expect(link).not.toHaveAttribute('aria-label');
    // The arrow is the eye's only; the ear hears "to".
    expect(screen.getByText('→')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('to')).toHaveClass('rs-visually-hidden');
  });

  it('reads a plain supporting figure as it is written', () => {
    renderList(
      <RankedList entries={[{ ...ENTRY, leading: '5.22×', support: '47 vs 9 an hour', detail: undefined }]} />
    );
    expect(screen.getByRole('link')).toHaveAccessibleName('Abyssal whip 5.22× 47 vs 9 an hour');
    expect(screen.getByRole('link')).not.toHaveAttribute('title');
  });

  it('carries a row without a supporting figure with no empty slot after the leading one', () => {
    const { container } = renderList(<RankedList entries={[{ ...ENTRY, support: undefined }]} />);
    expect(container.querySelector('.rs-ranked-support')).toBeNull();
    expect(container.querySelector('.rs-ranked-leading .rs-change')).toBeInTheDocument();
  });

  it('goes where it is told: a list of something other than items names its own destination', () => {
    renderList(<RankedList entries={[ENTRY]} itemPath={(id) => `/methods?item=${id}`} />);
    expect(screen.getByRole('link')).toHaveAttribute('href', '/methods?item=4151');
  });

  it('is an empty list without entries, never a broken one', () => {
    const { container } = renderList(<RankedList entries={[]} />);
    expect(container.querySelector('ul.rs-ranked')).toBeInTheDocument();
    expect(container.querySelectorAll('li')).toHaveLength(0);
  });

  it('loads as the shape of its rows and says so once', () => {
    const { container } = renderList(<RankedList loading loadingLabel="Loading guide price movers" />);
    const status = screen.getByRole('status', { name: 'Loading guide price movers' });
    expect(status).toHaveClass('rs-ranked--skeleton');
    expect(screen.getByText('Loading guide price movers…')).toHaveClass('rs-visually-hidden');
    const rows = status.querySelectorAll('.rs-ranked-item');
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      expect(row).toHaveAttribute('aria-hidden', 'true');
      expect(row.querySelector('.rs-ranked-icon')).not.toBeNull();
      expect(row.querySelector('.rs-ranked-name')).not.toBeNull();
      expect(row.querySelector('.rs-ranked-leading')).not.toBeNull();
      expect(row.querySelector('.rs-ranked-support')).not.toBeNull();
    }
    expect(container.querySelector('a')).toBeNull();
  });
});

describe('FromTo', () => {
  it('writes the older figure first and the unit once, at the end', () => {
    render(<FromTo from={100} to={60} />);
    const figures = [...document.querySelectorAll('.rs-money')].map((node) => node.textContent);
    expect(figures).toEqual(['100', '60 gp']);
    expect(screen.getByText('→')).toHaveAttribute('aria-hidden', 'true');
  });

  it('writes an unknown side as the em dash in the muted ink, never a 0', () => {
    render(<FromTo from={null} to={85000} />);
    expect(screen.getByText('—')).toHaveClass('rs-money', 'rs-figure--unknown');
    expect(screen.getByText('85k gp')).toHaveClass('rs-money');
    expect(document.body.textContent).not.toMatch(/(^|[^.\d])0([^.\d]|$)/);
  });
});
