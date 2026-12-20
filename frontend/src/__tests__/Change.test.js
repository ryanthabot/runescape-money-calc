import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import Change from '../components/Change';

function figure(props) {
  const { container } = render(<Change {...props} />);
  return container.querySelector('.rs-change');
}

describe('Change', () => {
  it('always writes the sign and the percent: +12.27 (+1.2%)', () => {
    render(<Change value={12.27} percent={1.2} />);
    expect(screen.getByText('+12.27 (+1.2%)')).toHaveClass('rs-change', 'trend-positive');
  });

  it('a loss carries its minus and reads red', () => {
    render(<Change value={-5} percent={-5.88} />);
    expect(screen.getByText('-5 (-5.9%)')).toHaveClass('trend-negative');
  });

  it('is the same figure for a percent on its own', () => {
    expect(figure({ percent: 12.34 })).toHaveTextContent('+12.3%');
    expect(figure({ percent: 12.34 })).toHaveClass('trend-positive');
    expect(figure({ percent: -5 })).toHaveTextContent('-5.0%');
    expect(figure({ percent: -5 })).toHaveClass('trend-negative');
  });

  it('is a value with its sign when no percent is part of the figure', () => {
    expect(figure({ value: 5 })).toHaveTextContent('+5');
    expect(figure({ value: -5 })).toHaveTextContent('-5');
    expect(figure({ value: 0 })).toHaveTextContent('0');
  });

  it('a flat change is neutral grey and says 0.0%', () => {
    expect(figure({ value: 0, percent: 0 })).toHaveTextContent('0 (0.0%)');
    expect(figure({ value: 0, percent: 0 })).toHaveClass('trend-neutral');
    expect(figure({ percent: 0 })).toHaveTextContent('0.0%');
    expect(figure({ percent: 0 })).toHaveClass('trend-neutral');
  });

  it('a value that rounded to zero beside a non-zero percent is not a flat change', () => {
    expect(figure({ value: 0, percent: 1.2 })).toHaveTextContent('0 (+1.2%)');
    expect(figure({ value: 0, percent: 1.2 })).toHaveClass('trend-positive');
  });

  it('flat is what the figure says: a part that rounds to zero has no sign and no colour', () => {
    // Whichever side of zero the raw number fell on.
    for (const percent of [-0.04, 0.04, 0]) {
      expect(figure({ percent }), String(percent)).toHaveTextContent(/^0\.0%$/);
      expect(figure({ percent }), String(percent)).toHaveClass('trend-neutral');
    }
    for (const props of [{ value: 0.4, money: true }, { value: -0.4, money: true }, { value: 0.00001 }, { value: -0.00001 }]) {
      expect(figure(props), JSON.stringify(props)).toHaveTextContent(/^0(?: gp)?$/);
      expect(figure(props)).toHaveClass('trend-neutral');
    }
    // The same with both parts: a value of zero and a percent that rounds to it.
    expect(figure({ value: -0.2, percent: -0.03, money: true })).toHaveTextContent('0 gp (0.0%)');
    expect(figure({ value: -0.2, percent: -0.03, money: true })).toHaveClass('trend-neutral');
    // A value that does not round away keeps its sign and its colour.
    expect(figure({ value: -0.5 })).toHaveTextContent('-0.5');
    expect(figure({ value: -0.5 })).toHaveClass('trend-negative');
  });

  it('an unknown change is an em dash in the muted ink, never 0', () => {
    const unknown = figure({ value: null, percent: null });
    expect(unknown).toHaveTextContent(/^—$/);
    expect(unknown).toHaveClass('trend-neutral');
    expect(figure({ percent: null })).toHaveTextContent(/^—$/);
    expect(figure({ value: NaN, percent: undefined })).toHaveTextContent(/^—$/);
  });

  it('names the part that is unknown when the other is known', () => {
    expect(figure({ value: -5, percent: null })).toHaveTextContent('-5 (—)');
    expect(figure({ value: null, percent: 2 })).toHaveTextContent('— (+2.0%)');
  });

  it('a change in gp carries its unit', () => {
    expect(figure({ value: 1234, percent: 2.1, money: true })).toHaveTextContent('+1,234 gp (+2.1%)');
    expect(figure({ value: -1230000, percent: -3.4, money: true, compact: true })).toHaveTextContent(
      '-1.23m gp (-3.4%)'
    );
    expect(figure({ value: 1200, percent: 1, compact: true })).toHaveTextContent('+1.2k (+1.0%)');
  });

  it('the chip form is the same text on its own soft tint', () => {
    render(<Change value={5} percent={1.71} chip />);
    const chip = screen.getByText('+5 (+1.7%)');
    expect(chip).toHaveClass('rs-change--chip', 'trend-positive');
    render(<Change value={-5} percent={-1.71} chip />);
    expect(screen.getByText('-5 (-1.7%)')).toHaveClass('rs-change--chip', 'trend-negative');
  });

  it('never shows an arrow in place of the number, and no colour without a sign', () => {
    for (const props of [
      { value: 12.27, percent: 1.2 },
      { value: -12.27, percent: -1.2 },
      { percent: 3.3 },
      { percent: -3.3 }
    ]) {
      const text = figure(props).textContent;
      expect(text).toMatch(/^[+-]/);
      expect(text).not.toMatch(/[▲▼↑↓]/);
    }
  });
});
