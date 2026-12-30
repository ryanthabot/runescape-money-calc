import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  VolumeFigure,
  LiquidityBadge,
  volumeColumn,
  liquidityColumn
} from '../components/Liquidity';
import DataTable from '../components/DataTable';
import {
  formatVolume,
  formatDuration,
  volumeWords,
  liquidityWords,
  LIQUIDITY_LABEL,
  LIQUIDITY_VARIANT
} from '../liquidity';

// The shared liquidity parts (issue #1515): the volume figure in the mono
// face with its unit, the verdict as the one shared Badge, the sentence in
// words as the tooltip, and an unknown as the em dash - never a 0.

const FETCHED_AT = '2026-12-29T12:00:00.000Z';

const liquidRow = {
  volume: { one_hour: 12000, five_minute: 1100, fetched_at: FETCHED_AT },
  volume_reason: null,
  volume_item: { id: 8778, name: 'Oak plank' },
  output_per_hour: 10000,
  sell_through_minutes: 50,
  liquidity: 'liquid',
  liquidity_reason: null
};

describe('liquidity words', () => {
  it('writes the volume with its unit, and the em dash for none', () => {
    expect(formatVolume(liquidRow.volume)).toBe('12k/h traded');
    expect(formatVolume({ one_hour: 12300, five_minute: null, fetched_at: FETCHED_AT })).toBe('12.3k/h traded');
    expect(formatVolume(null)).toBe('—');
    expect(formatVolume({ one_hour: null })).toBe('—');
    expect(formatVolume({ one_hour: 215653, five_minute: 183 })).toBe('216k/h traded');
  });

  it('writes a sell-through duration in words', () => {
    expect(formatDuration(0.07)).toBe('under a minute');
    expect(formatDuration(50)).toBe('~50 min');
    expect(formatDuration(90)).toBe('~1.5 hr');
    expect(formatDuration(180)).toBe('~3 hr');
    expect(formatDuration(4320)).toBe('~3 days');
    expect(formatDuration(3600)).toBe('~2.5 days'); // a volume of 5 against 300 made an hour
    expect(formatDuration(45 * 1440)).toBe('~45 days');
    // A thin market's wait reads in months past two of them.
    expect(formatDuration(120000)).toBe('~3 months'); // 83 days
    expect(formatDuration(120000 * 3)).toBe('~8 months');
    expect(formatDuration(null)).toBe('—');
  });

  it('writes what traded, with the 5-minute block only when the item traded in it', () => {
    expect(volumeWords(liquidRow.volume)).toBe('12k traded in the last hour, 1.1k in the last 5 minutes');
    expect(volumeWords({ one_hour: 12000, five_minute: null })).toBe('12k traded in the last hour');
    expect(volumeWords(null)).toBeNull();
  });

  it('writes the tooltip in words: the item, the sell-through at the rate, then what traded', () => {
    expect(liquidityWords(liquidRow)).toBe(
      'Oak plank: ~50 min to sell 10k at this rate · 12k traded in the last hour, 1.1k in the last 5 minutes'
    );
    expect(
      liquidityWords({
        ...liquidRow,
        volume: { one_hour: 5, five_minute: null, fetched_at: FETCHED_AT },
        sell_through_minutes: 120000,
        liquidity: 'thin'
      })
    ).toBe('Oak plank: ~3 months to sell 10k at this rate · 5 traded in the last hour');
  });

  it('says in words when the output did not trade', () => {
    expect(
      liquidityWords({
        volume: null,
        volume_reason: 'not traded in the last hour',
        volume_item: { id: 32623, name: 'Eternal plank' },
        output_per_hour: 13,
        sell_through_minutes: null,
        liquidity: 'thin',
        liquidity_reason: null
      })
    ).toBe('Eternal plank was not traded in the last hour: whatever you make of it will take a long time to sell');
    expect(
      liquidityWords({
        volume: null,
        volume_reason: 'not traded in the last hour',
        volume_item: { id: 48763, name: 'Chronotes' },
        output_per_hour: null,
        sell_through_minutes: null,
        liquidity: 'thin',
        liquidity_reason: null
      })
    ).toBe('Chronotes was not traded in the last hour: whatever you make of it will take a long time to sell');
  });

  it('writes the reason when there is no verdict: no rate, no feed, no item', () => {
    expect(
      liquidityWords({
        ...liquidRow,
        output_per_hour: null,
        sell_through_minutes: null,
        liquidity: null,
        liquidity_reason: 'no actions-per-hour rate'
      })
    ).toBe('12k traded in the last hour, 1.1k in the last 5 minutes · no actions-per-hour rate, so no sell-through time');
    expect(
      liquidityWords({
        volume: null,
        volume_reason: 'live trade feed unavailable',
        volume_item: { id: 8778, name: 'Oak plank' },
        output_per_hour: 13,
        sell_through_minutes: null,
        liquidity: null,
        liquidity_reason: 'live trade feed unavailable'
      })
    ).toBe('Live trade feed unavailable: no traded volume right now');
    expect(
      liquidityWords({
        volume: null,
        volume_reason: 'output item not in the catalogue',
        volume_item: null,
        output_per_hour: 13,
        sell_through_minutes: null,
        liquidity: null,
        liquidity_reason: 'output item not in the catalogue'
      })
    ).toBe('Output item not in the catalogue: no traded volume');
    expect(liquidityWords(null)).toBeNull();
  });

  it('names each verdict once and gives it the colour of its meaning', () => {
    expect(LIQUIDITY_LABEL).toEqual({ liquid: 'Liquid', slow: 'Slow', thin: 'Thin' });
    expect(LIQUIDITY_VARIANT).toEqual({ liquid: 'success', slow: 'warning', thin: 'error' });
  });
});

describe('VolumeFigure', () => {
  it('is the mono figure with its unit, the sentence in words as its tooltip', () => {
    render(<VolumeFigure volume={liquidRow.volume} title={liquidityWords(liquidRow)} />);
    const figure = screen.getByText('12k/h traded');
    expect(figure).toHaveClass('rs-money');
    expect(figure).not.toHaveClass('rs-figure--unknown');
    expect(figure).toHaveAttribute('title', expect.stringContaining('~50 min to sell 10k at this rate'));
  });

  it('is the em dash in the muted ink for no volume, never a 0, with the reason', () => {
    const { container } = render(
      <VolumeFigure volume={null} title="Eternal plank was not traded in the last hour" />
    );
    const dash = screen.getByText('—');
    expect(dash).toHaveClass('rs-figure--unknown');
    expect(container.querySelector('[title]')).toHaveAttribute('title', 'Eternal plank was not traded in the last hour');
    expect(container.textContent).not.toContain('0');
  });
});

describe('LiquidityBadge', () => {
  it.each([
    ['liquid', 'Liquid', 'success'],
    ['slow', 'Slow', 'warning'],
    ['thin', 'Thin', 'error']
  ])('is the shared Badge for %s', (verdict, label, variant) => {
    render(<LiquidityBadge liquidity={verdict} title="the words" />);
    const badge = screen.getByText(label);
    expect(badge).toHaveClass('rs-badge', `rs-badge--${variant}`);
    expect(badge).toHaveAttribute('data-variant', variant);
    expect(badge).toHaveAttribute('title', 'the words');
  });

  it('is the em dash for no verdict, the reason as the tooltip', () => {
    render(<LiquidityBadge liquidity={null} title="no actions-per-hour rate" />);
    expect(screen.getByText('—')).toHaveClass('rs-figure--unknown');
    expect(screen.queryByText(/Liquid|Slow|Thin/)).not.toBeInTheDocument();
  });
});

describe('the liquidity columns', () => {
  it('read the route\u2019s fields off the row, as lines of a card', () => {
    expect(volumeColumn).toMatchObject({ key: 'volume', label: 'Traded volume', numeric: true, card: 'line' });
    expect(liquidityColumn).toMatchObject({ key: 'liquidity', label: 'Liquidity', card: 'line' });
    const rows = [
      liquidRow,
      {
        volume: null,
        volume_reason: 'not traded in the last hour',
        volume_item: { id: 32623, name: 'Eternal plank' },
        output_per_hour: 13,
        sell_through_minutes: null,
        liquidity: 'thin',
        liquidity_reason: null
      }
    ];
    render(
      <DataTable
        sortable={false}
        columns={[{ key: 'name', label: 'Output', card: 'title' }, volumeColumn, liquidityColumn]}
        rows={rows.map((row, index) => ({ ...row, name: row.volume_item.name, id: index }))}
        caption="Conversions"
      />
    );
    const headers = screen.getAllByRole('columnheader').map((th) => th.textContent);
    expect(headers).toEqual(['Output', 'Traded volume', 'Liquidity']);
    const oak = screen.getByRole('row', { name: /Oak plank/ });
    expect(oak).toHaveTextContent('12k/h traded');
    expect(oak).toHaveTextContent('Liquid');
    const eternal = screen.getByRole('row', { name: /Eternal plank/ });
    expect(eternal).toHaveTextContent('Thin');
    expect(eternal.querySelectorAll('.rs-figure--unknown')).toHaveLength(1);
  });
});
