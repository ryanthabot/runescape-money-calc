import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import Money from '../components/Money';

// The Money figure's own tests. (Named for the component: on a case-insitive
// file system `Money.test.js` would be money.test.js, the formatter's suite.)
function figure(props) {
  const { container } = render(<Money {...props} />);
  return container.querySelector('.rs-money');
}

describe('Money', () => {
  it('writes a ledger column in full, with thousands separators and the unit', () => {
    expect(figure({ value: 1042371 })).toHaveTextContent(/^1,042,371 gp$/);
    expect(figure({ value: 1234 })).toHaveTextContent(/^1,234 gp$/);
  });

  it('writes a narrow column compact', () => {
    expect(figure({ value: 13900000, compact: true })).toHaveTextContent(/^13.9m gp$/);
    expect(figure({ value: 2500000, compact: true })).toHaveTextContent(/^2.5m gp$/);
    expect(figure({ value: 677, compact: true })).toHaveTextContent(/^677 gp$/);
  });

  it('leaves the unit to the column header when asked', () => {
    expect(figure({ value: 1042371, showUnit: false })).toHaveTextContent(/^1,042,371$/);
    expect(figure({ value: 13900000, compact: true, showUnit: false })).toHaveTextContent(/^13.9m$/);
  });

  it('zero is a value, not a dash', () => {
    expect(figure({ value: 0 })).toHaveTextContent(/^0 gp$/);
    expect(figure({ value: 0 })).not.toHaveClass('rs-figure--unknown');
  });

  it('an unknown price is an em dash in the muted ink, never 0', () => {
    for (const value of [null, undefined, NaN, '1,200', '12.5', '']) {
      const unknown = figure({ value });
      expect(unknown, String(value)).toHaveTextContent(/^—$/);
      expect(unknown).toHaveClass('rs-figure--unknown');
    }
  });

  it('renders an exact whole-gp amount past the safe integer, digit for digit', () => {
    // A trade's exact product arrives as a decimal digit string: the shared
    // figure groups every digit, never a rounded number.
    const exact = figure({ value: '999999998000000001' });
    expect(exact).toHaveTextContent(/^999,999,998,000,000,001 gp$/);
    expect(exact).not.toHaveClass('rs-figure--unknown');
    // It is never compacted (that form rounds), and a header carrying the unit
    // still drops it.
    expect(figure({ value: '999999998000000001', compact: true })).toHaveTextContent(
      /^999,999,998,000,000,001 gp$/
    );
    expect(figure({ value: '999999998000000001', showUnit: false })).toHaveTextContent(
      /^999,999,998,000,000,001$/
    );
    // A signed exact figure takes its sign's colour, like any other gain, and
    // writes the sign itself: dropping `{ signed }` keeps the colour and loses
    // the plus, so assert the text too. Zero carries no plus.
    expect(figure({ value: '2500000', signed: true })).toHaveClass('trend-positive');
    expect(figure({ value: '2500000', signed: true })).toHaveTextContent(/^\+2,500,000 gp$/);
    expect(figure({ value: '0', signed: true })).toHaveClass('trend-neutral');
    expect(figure({ value: '0', signed: true })).toHaveTextContent(/^0 gp$/);
    expect(figure({ value: '2500000' })).toHaveTextContent(/^2,500,000 gp$/);
  });

  it('rounds to the whole gp money.js rounds to', () => {
    expect(figure({ value: 1199.6 })).toHaveTextContent(/^1,200 gp$/);
  });

  it('a signed figure is a gain or a loss, in the colour of its sign', () => {
    expect(figure({ value: 1234, signed: true })).toHaveTextContent(/^\+1,234 gp$/);
    expect(figure({ value: 1234, signed: true })).toHaveClass('trend-positive');
    expect(figure({ value: -1234, signed: true })).toHaveTextContent(/^-1,234 gp$/);
    expect(figure({ value: -1234, signed: true })).toHaveClass('trend-negative');
    expect(figure({ value: 0, signed: true })).toHaveTextContent(/^0 gp$/);
    expect(figure({ value: 0, signed: true })).not.toHaveClass('trend-positive');
  });

  it('the emphasis variant is the one that takes the gold sheen, and a plain price never does', () => {
    expect(figure({ value: 1234 })).not.toHaveClass('rs-money--emphasis');
    expect(figure({ value: 1234, emphasis: true })).toHaveClass('rs-money--emphasis');
    expect(figure({ value: 1234, emphasis: true })).toHaveTextContent(/^1,234 gp$/);
  });

  it('an unknown figure keeps the muted ink when emphasis is asked for', () => {
    // The sheen class comes after the unknown class in components.css, so an
    // unknown figure carrying it would be painted by the gold sheen instead of
    // the muted ink. Emphasis is for a total the player owns: a known figure.
    for (const value of [null, undefined, NaN, '1,200', '']) {
      const unknown = figure({ value, emphasis: true });
      expect(unknown, String(value)).toHaveTextContent(/^—$/);
      expect(unknown).toHaveClass('rs-figure--unknown');
      expect(unknown).not.toHaveClass('rs-money--emphasis');
    }
    // An exact whole-gp string is a known figure, and keeps the sheen.
    expect(figure({ value: '999999998000000001', emphasis: true })).toHaveClass('rs-money--emphasis');
  });

  it('the hero variant is the figure of a hero card: large, and still a price (no sheen)', () => {
    expect(figure({ value: 69841, hero: true })).toHaveClass('rs-money--hero');
    expect(figure({ value: 69841, hero: true })).not.toHaveClass('rs-money--emphasis');
    expect(figure({ value: 69841, hero: true })).toHaveTextContent(/^69,841 gp$/);
    // An unknown price stays the em dash at any size.
    expect(figure({ value: null, hero: true })).toHaveTextContent(/^—$/);
    expect(figure({ value: 1234 })).not.toHaveClass('rs-money--hero');
  });

  it('carries an extra class and the other attributes through', () => {
    render(<Money value={5} className="profit" data-testid="total" title="5" />);
    expect(screen.getByTestId('total')).toHaveClass('rs-money', 'profit');
  });

  it('names another currency in the place of gp, and keeps gp for coins', () => {
    // A shop line sold for tokkul: the same figure, its own unit.
    expect(figure({ value: 90000, unit: 'tokkul' })).toHaveTextContent(/^90,000 tokkul$/);
    expect(figure({ value: 90000, unit: 'tokkul', compact: true })).toHaveTextContent(/^90k tokkul$/);
    expect(figure({ value: 5, unit: 'tokkul', signed: true })).toHaveTextContent(/^\+5 tokkul$/);
    // showUnit={false} drops gp for a column header that carries it; another
    // currency is always named, whatever its column header says.
    expect(figure({ value: 90000, unit: 'tokkul', showUnit: false })).toHaveTextContent(/^90,000 tokkul$/);
    expect(figure({ value: 90000, unit: 'gp', showUnit: false })).toHaveTextContent(/^90,000$/);
    expect(figure({ value: null, unit: 'tokkul' })).toHaveTextContent(/^—$/);
  });
});
