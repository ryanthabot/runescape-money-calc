import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import SignalBadges from '../components/SignalBadges';

// A row's market signals as the shared Badge, one per label
// (docs/design/direction.md, section 6.17).

const NOW = Date.parse('2026-12-19T14:05:00.000Z');

const SURGE = {
  label: 'surge',
  kind: 'stored-history',
  age: '2026-12-19',
  figure: { name: 'deviation7dPct', value: 21.49, threshold: 10 }
};
const THIN = {
  label: 'thin',
  kind: 'stored-history',
  age: '2026-12-19',
  figure: { name: 'avgVolume', value: 42, threshold: 100 }
};

describe('SignalBadges', () => {
  it('is one neutral Badge per signal, in the order the service gives them, each with its figure in the tooltip', () => {
    const { container } = render(<SignalBadges signals={[SURGE, THIN]} now={NOW} />);

    const list = container.querySelector('ul.rs-signals');
    const items = list.querySelectorAll('li');
    const badges = list.querySelectorAll('li > .rs-badge');
    expect([...badges].map((badge) => badge.textContent)).toEqual(['Surge', 'Thin']);
    for (const badge of badges) expect(badge).toHaveClass('rs-badge--neutral');
    // The tooltip sits on the badge's list item: the Badge itself takes no
    // attributes beyond its variant.
    expect(items[0]).toHaveAttribute(
      'title',
      'Surge — +21.5% against the 7-day average, flagged from 10%. Stored daily history, as of 19 Dec.'
    );
    expect(items[1]).toHaveAttribute(
      'title',
      'Thin — 42 traded a day on average, flagged below 100. Stored daily history, as of 19 Dec.'
    );
  });

  it('makes the Badge gold for a label the player has chosen in the Signal filter, and only that one', () => {
    const { container } = render(<SignalBadges signals={[SURGE, THIN]} active={['surge']} now={NOW} />);
    const badges = [...container.querySelectorAll('.rs-badge')];
    expect(badges[0]).toHaveClass('rs-badge--gold');
    expect(badges[0]).not.toHaveClass('rs-badge--neutral');
    expect(badges[1]).toHaveClass('rs-badge--neutral');
  });

  it('says "None", in the muted ink, for a row with nothing flagged', () => {
    const { container } = render(<SignalBadges signals={[]} />);
    const none = container.querySelector('.rs-signals-none');
    expect(none).toHaveTextContent('None');
    expect(container.querySelector('ul')).toBeNull();
  });

  it('says an answer that carries no signals at all is an unknown figure: the em dash, not "None"', () => {
    const { container } = render(<SignalBadges signals={undefined} />);
    expect(container.querySelector('.rs-figure--unknown')).toHaveTextContent('—');
    expect(container.querySelector('.rs-signals-none')).toBeNull();
  });

  it('still badges a label these words have not met', () => {
    const { container } = render(<SignalBadges signals={[{ label: 'new_signal', kind: null, age: null }]} now={NOW} />);
    expect(screen.getByText('New signal')).toHaveClass('rs-badge');
    expect(container.querySelector('ul.rs-signals li')).toHaveAttribute(
      'title',
      'New signal. Source unknown, age unknown.'
    );
  });
});
