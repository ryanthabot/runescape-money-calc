import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import * as api from '../api';
import { ItemHistoryChart, OVERLAY_DASH, CHART_RANGES } from '../components/PriceChart';
import { formatNumber } from '../money';
import { formatChartDay, formatChartMonth, formatDateLong } from '../dateTime';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

const POINTS = Array.from({ length: 6 }, (_, i) => ({ day: `2026-01-0${i+1}`, price: 100 + i * 10, volume: 10 + i }));

const OVERLAYS = {
  ma30: [null, null, null, 120, 130, 140],
  ma90: [null, null, null, null, null, null],
  ma200: [null, null, null, null, null, null],
  median90: [null, null, null, null, null, null]
};

const allOnOverlays = {
  ma30: [null, null, null, 1, 2, 3],
  ma90: [null, null, null, 1, 2, 3],
  ma200: [null, null, null, 1, 2, 3],
  median90: [null, null, null, 1, 2, 3]
};

const ALL_LABELS = ['30-day MA', '90-day MA', '200-day MA', '90-day median'];

// The chart labels render through the shared en-US formatters, so the
// expectations hold no matter which locale the runner has.

// A 90-day series ending 2026-12-18, with every overlay defined.
function quarter() {
  const end = Date.UTC(2026, 11, 18);
  const points = Array.from({ length: 90 }, (_, i) => ({
    day: new Date(end - (89 - i) * 86400000).toISOString().slice(0, 10),
    price: 1000 + i,
    volume: 100 + i
  }));
  const prices = points.map((p) => p.price);
  const ma = (n) => prices.map((_, i) => (i + 1 < n ? null : i));
  return {
    points,
    overlays: { ma30: ma(30), ma90: ma(90), ma200: ma(200), median90: ma(90) }
  };
}

// The answer the history route serves for an asked window: that window's
// points with the overlays recomputed over them (the mock cuts the same
// arrays), and the range meta alongside. `days == null` is the legacy view:
// the whole series, no range meta.
function ranged(data, days) {
  const offset = days == null ? 0 : Math.max(0, data.points.length - days);
  const points = data.points.slice(offset);
  const cut = (values) => values.slice(offset);
  return {
    data: {
      points,
      days_stored: 90,
      ...(days != null
        ? {
            range: {
              days,
              from: `${points[0].day}T00:00:00.000Z`,
              to: `${points[points.length - 1].day}T00:00:00.000Z`
            },
            gaps: [],
            sources: {
              archive: { points: 0, first: null, last: null },
              daily: { points: points.length, first: points[0].day, last: points[points.length - 1].day }
            }
          }
        : {}),
      overlays: {
        ma30: cut(data.overlays.ma30),
        ma90: cut(data.overlays.ma90),
        ma200: cut(data.overlays.ma200),
        median90: cut(data.overlays.median90)
      }
    }
  };
}

describe('PriceChart', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
  });

  it('renders the legend as a readout of the latest day', async () => {
    api.getItemHistory.mockResolvedValue({ data: { points: POINTS } });
    const { container } = render(<ItemHistoryChart itemId={4151} />);
    await screen.findByRole('img');
    const legend = container.querySelector('.history-chart-legend');
    expect(within(legend).getByText('Price')).toBeInTheDocument();
    expect(within(legend).getByText('150 gp')).toBeInTheDocument();
    expect(within(legend).getByText('Volume')).toBeInTheDocument();
    expect(within(legend).getByText('15')).toBeInTheDocument();
    // Nothing is probed at rest: no crosshair, no date tag.
    expect(container.querySelector('.chart-crosshair')).toBeNull();
    expect(container.querySelector('.chart-date')).toBeNull();
  });

  it('shows disabled toggles with one reason they each describe', async () => {
    api.getItemHistory.mockResolvedValue({ data: { points: POINTS, days_stored: 2, overlays: OVERLAYS } });
    render(<ItemHistoryChart itemId={4151} />);
    await screen.findByRole('group', { name: 'Chart overlays' });
    const reason = screen.getByText(/days of history; 2 recorded\.$/i);
    expect(reason).toHaveTextContent(
      '90-day MA needs 90, 200-day MA needs 200 and 90-day median needs 90 days of history; 2 recorded.'
    );
    const disabled = screen.getByRole('button', { name: '90-day MA' });
    expect(disabled).toBeDisabled();
    expect(disabled).toHaveAccessibleDescription(reason.textContent);
    const enabled = screen.getByRole('button', { name: '30-day MA' });
    expect(enabled).not.toBeDisabled();
    expect(enabled).not.toHaveAttribute('aria-describedby');
  });

  it('names the one unavailable overlay in a sentence', async () => {
    api.getItemHistory.mockResolvedValue({
      data: {
        points: POINTS,
        days_stored: 150,
        overlays: { ma30: OVERLAYS.ma30, ma90: allOnOverlays.ma90, ma200: [null, null, null, null, null, null], median90: allOnOverlays.median90 }
      }
    });
    render(<ItemHistoryChart itemId={4151} />);
    expect(
      await screen.findByText('200-day MA needs 200 days of history; 150 recorded.')
    ).toBeInTheDocument();
  });

  it('pressing 30-day MA adds the line and a legend entry with its value', async () => {
    api.getItemHistory.mockResolvedValue({ data: { points: POINTS, overlays: OVERLAYS } });
    const { container } = render(<ItemHistoryChart itemId={4151} />);
    const btn = await screen.findByRole('button', { name: '30-day MA' });
    expect(btn).not.toBeDisabled();
    fireEvent.click(btn);
    expect(container.querySelector('.chart-overlay-ma30')).not.toBeNull();
    const entries = Array.from(container.querySelectorAll('.legend-item'));
    const entry = entries.find((el) => el.textContent.includes('30-day MA'));
    expect(entry).toHaveTextContent('30-day MA140');
    fireEvent.click(btn);
    expect(container.querySelector('.chart-overlay-ma30')).toBeNull();
    expect(Array.from(container.querySelectorAll('.legend-item')).some((el) => el.textContent.includes('30-day MA'))).toBe(false);
  });

  it('a legend value is a dash where the overlay has no value on the readout day', async () => {
    api.getItemHistory.mockResolvedValue({ data: { points: POINTS, overlays: OVERLAYS } });
    const { container } = render(<ItemHistoryChart itemId={4151} />);
    fireEvent.click(await screen.findByRole('button', { name: '30-day MA' }));
    const chart = screen.getByRole('img');
    fireEvent.focus(chart);
    fireEvent.keyDown(chart, { key: 'Home' });
    const entry = Array.from(container.querySelectorAll('.legend-item')).find((el) =>
      el.textContent.includes('30-day MA')
    );
    expect(entry).toHaveTextContent('30-day MA—');
  });

  it('group name and pressed states', async () => {
    api.getItemHistory.mockResolvedValue({ data: { points: POINTS, days_stored: 2, overlays: OVERLAYS } });
    render(<ItemHistoryChart itemId={4151} />);
    const group = await screen.findByRole('group', { name: 'Chart overlays' });
    expect(group).toBeInTheDocument();
    const btn = screen.getByRole('button', { name: '30-day MA' });
    expect(btn).toHaveAttribute('aria-pressed', 'false');
  });

  it('shows the note when an average is on', async () => {
    api.getItemHistory.mockResolvedValue({ data: { points: POINTS, days_stored: 30, overlays: OVERLAYS } });
    render(<ItemHistoryChart itemId={4151} />);
    fireEvent.click(await screen.findByRole('button', { name: '30-day MA' }));
    expect(await screen.findByText('Averages use the days recorded; the app records a day when it runs.')).toBeInTheDocument();
  });

  it('calls getItemHistory once', async () => {
    api.getItemHistory.mockResolvedValue({ data: { points: POINTS } });
    render(<ItemHistoryChart itemId={4151} />);
    await screen.findByRole('img');
    expect(api.getItemHistory).toHaveBeenCalledTimes(1);
  });

  function makeCase(overlayKey, className, label) {
    it(`pressing ${label} adds the line and legend entry and removes on second press`, async () => {
      api.getItemHistory.mockResolvedValue({
        data: { points: POINTS, days_stored: 6, overlays: allOnOverlays }
      });
      const { container } = render(<ItemHistoryChart itemId={4151} />);
      const btn = await screen.findByRole('button', { name: label });
      expect(btn).not.toBeDisabled();
      fireEvent.click(btn);
      expect(container.querySelector(className)).not.toBeNull();
      const legendHas = Array.from(container.querySelectorAll('.legend-item')).some((el) => el.textContent.includes(label));
      expect(legendHas).toBe(true);
      fireEvent.click(btn);
      expect(container.querySelector(className)).toBeNull();
    });
  }

  makeCase('ma90', '.chart-overlay-ma90', '90-day MA');
  makeCase('ma200', '.chart-overlay-ma200', '200-day MA');
  makeCase('median90', '.chart-overlay-median', '90-day median');

  it('each legend swatch mirrors its overlay line dash pattern and colour', async () => {
    api.getItemHistory.mockResolvedValue({
      data: { points: POINTS, days_stored: 6, overlays: allOnOverlays }
    });
    const { container } = render(<ItemHistoryChart itemId={4151} />);
    for (const label of ALL_LABELS) {
      fireEvent.click(await screen.findByRole('button', { name: label }));
    }
    // [overlay key, chart line class, legend swatch class]
    const cases = [
      ['ma30', '.chart-overlay-ma30', '.legend-swatch-ma30'],
      ['ma90', '.chart-overlay-ma90', '.legend-swatch-ma90'],
      ['ma200', '.chart-overlay-ma200', '.legend-swatch-ma200'],
      ['median', '.chart-overlay-median', '.legend-swatch-median']
    ];
    for (const [key, lineClass, swatchClass] of cases) {
      const line = container.querySelector(lineClass);
      const swatchLine = container.querySelector(`${swatchClass} line`);
      expect(line, `chart line ${lineClass} missing`).not.toBeNull();
      expect(swatchLine, `legend swatch ${swatchClass} missing`).not.toBeNull();
      expect(swatchLine.getAttribute('stroke-dasharray')).toBe(
        line.getAttribute('stroke-dasharray')
      );
      expect(swatchLine.getAttribute('stroke')).toBe(line.getAttribute('stroke'));
      // The same stroke width too, so the pattern reads at the same scale.
      expect(swatchLine.getAttribute('stroke-width')).toBe(line.getAttribute('stroke-width'));
      if (OVERLAY_DASH[key]) {
        expect(line.getAttribute('stroke-dasharray')).toBe(OVERLAY_DASH[key]);
      } else {
        expect(line.getAttribute('stroke-dasharray')).toBeNull();
      }
    }
  });

  it('each overlay chip carries a swatch in the colour of its line', async () => {
    api.getItemHistory.mockResolvedValue({
      data: { points: POINTS, days_stored: 6, overlays: allOnOverlays }
    });
    const { container } = render(<ItemHistoryChart itemId={4151} />);
    await screen.findByRole('img');
    // [chip label, chart line class]: the swatch is the key to the chart's line.
    const cases = [
      ['30-day MA', '.chart-overlay-ma30'],
      ['90-day MA', '.chart-overlay-ma90'],
      ['200-day MA', '.chart-overlay-ma200'],
      ['90-day median', '.chart-overlay-median']
    ];
    for (const [label] of cases) {
      const chip = screen.getByRole('button', { name: label });
      const swatch = chip.querySelector('.chart-toggle-swatch');
      expect(swatch, `swatch missing on ${label}`).not.toBeNull();
      // Decoration for the eye only: it never becomes part of the chip's name.
      expect(swatch).toHaveAttribute('aria-hidden', 'true');
    }
    for (const [label, lineClass] of cases) {
      fireEvent.click(screen.getByRole('button', { name: label }));
      const swatch = screen.getByRole('button', { name: label }).querySelector('.chart-toggle-swatch');
      const line = container.querySelector(lineClass);
      expect(line, `chart line ${lineClass} missing`).not.toBeNull();
      expect(swatch.style.getPropertyValue('--chart-series')).toBe(line.getAttribute('stroke'));
    }
  });

  it('turning all four toggles on keeps a single getItemHistory call', async () => {
    api.getItemHistory.mockResolvedValue({
      data: { points: POINTS, days_stored: 6, overlays: allOnOverlays }
    });
    render(<ItemHistoryChart itemId={4151} />);
    for (const label of ALL_LABELS) {
      fireEvent.click(await screen.findByRole('button', { name: label }));
    }
    expect(api.getItemHistory).toHaveBeenCalledTimes(1);
  });

  it('arrow keys move the readout a day at a time and announce each day', async () => {
    api.getItemHistory.mockResolvedValue({ data: { points: POINTS, overlays: allOnOverlays } });
    const { container } = render(<ItemHistoryChart itemId={4151} />);
    for (const label of ALL_LABELS) {
      fireEvent.click(await screen.findByRole('button', { name: label }));
    }
    const chart = screen.getByRole('img');
    const legend = () => container.querySelector('.history-chart-legend');
    const tag = () => container.querySelector('.chart-date-text');
    const live = screen.getByRole('status');

    // At rest the legend reads the latest day and nothing is announced.
    expect(legend()).toHaveTextContent('150 gp');
    expect(live).toHaveTextContent('');

    // Focusing puts the crosshair on the latest day.
    const day = (date) => formatChartDay(date);
    fireEvent.focus(chart);
    expect(container.querySelector('.chart-crosshair')).not.toBeNull();
    expect(tag()).toHaveTextContent(day('2026-01-06'));
    expect(live).toHaveTextContent(
      `${day('2026-01-06')}: price 150 gp, volume 15, 30-day MA 3 gp, 90-day MA 3 gp, 200-day MA 3 gp, 90-day median 3 gp`
    );

    fireEvent.keyDown(chart, { key: 'ArrowLeft' });
    expect(legend()).toHaveTextContent('140 gp');
    expect(tag()).toHaveTextContent(day('2026-01-05'));

    fireEvent.keyDown(chart, { key: 'Home' });
    // No average exists on the first day, so none is announced there.
    expect(live).toHaveTextContent(`${day('2026-01-01')}: price 100 gp, volume 10, 90-day median 3 gp`);

    fireEvent.keyDown(chart, { key: 'End' });
    expect(legend()).toHaveTextContent('150 gp');

    // Escape is not the chart's: it stays free to close the drawer.
    fireEvent.keyDown(chart, { key: 'Escape' });
    expect(container.querySelector('.chart-crosshair')).not.toBeNull();

    // Leaving the chart clears the probe.
    fireEvent.blur(chart);
    expect(container.querySelector('.chart-crosshair')).toBeNull();
    expect(tag()).toBeNull();
    expect(legend()).toHaveTextContent('150 gp');
  });

  it('the pointer probes the nearest day and leaving clears it', async () => {
    api.getItemHistory.mockResolvedValue({ data: { points: POINTS, overlays: allOnOverlays } });
    const { container } = render(<ItemHistoryChart itemId={4151} />);
    for (const label of ALL_LABELS) {
      fireEvent.click(await screen.findByRole('button', { name: label }));
    }
    const chart = await screen.findByRole('img');
    const legend = () => container.querySelector('.history-chart-legend');
    // The chart's own box: 760 wide at x=100 (the unmeasured fallback width).
    chart.getBoundingClientRect = () => ({ left: 100, top: 0, width: 760, height: 320 });

    // Day 5 of 6 sits at 48 + (4 / 5) × 698 = 606.4 into the chart.
    fireEvent.pointerMove(chart, { clientX: 100 + 606.4, clientY: 40 });
    expect(container.querySelector('.chart-crosshair')).not.toBeNull();
    expect(legend()).toHaveTextContent('140 gp');
    // A marker on each of the four visible overlays, and the bar of that day.
    expect(container.querySelectorAll('.chart-probe-dot').length).toBe(4);
    expect(container.querySelectorAll('.history-vol-bar-active').length).toBe(1);

    fireEvent.pointerLeave(chart);
    expect(container.querySelector('.chart-crosshair')).toBeNull();
    expect(legend()).toHaveTextContent('150 gp');
    expect(container.querySelector('.history-vol-bar-active')).toBeNull();
  });

  it('marks the month starts that clear their neighbours', async () => {
    const data = quarter();
    api.getItemHistory.mockResolvedValue({ data: { points: data.points, overlays: data.overlays } });
    const { container } = render(<ItemHistoryChart itemId={4151} />);
    await screen.findByRole('img');
    const monthLabel = (day) => formatChartMonth(day);
    const labels = () =>
      Array.from(container.querySelectorAll('.history-chart-svg text.chart-text-dim[text-anchor="middle"]')).map(
        (el) => el.textContent
      );
    // 20 Sep to 18 Dec: October clears the start label at the chart's full width.
    expect(container.querySelectorAll('.chart-grid-line-month').length).toBe(3);
    expect(labels()).toEqual([
      monthLabel('2026-10-01'),
      monthLabel('2026-11-01'),
      monthLabel('2026-12-01')
    ]);

    // A date tag under the probe takes the place of any label it lands on.
    const chart = screen.getByRole('img');
    fireEvent.focus(chart);
    fireEvent.keyDown(chart, { key: 'Home' });
    for (let i = 0; i < 42; i += 1) fireEvent.keyDown(chart, { key: 'ArrowRight' });
    expect(container.querySelector('.chart-date-text')).toHaveTextContent(
      formatChartDay('2026-11-01')
    );
    expect(labels()).toEqual([monthLabel('2026-10-01'), monthLabel('2026-12-01')]);
    // The hairlines stay; only the names step aside.
    expect(container.querySelectorAll('.chart-grid-line-month').length).toBe(3);
  });

  it('keeps a visible average inside the price band', async () => {
    api.getItemHistory.mockResolvedValue({
      data: { points: POINTS, overlays: { ...OVERLAYS, ma30: [null, null, null, 900, 950, 1000] } }
    });
    const { container } = render(<ItemHistoryChart itemId={4151} />);
    fireEvent.click(await screen.findByRole('button', { name: '30-day MA' }));
    const line = container.querySelector('.chart-overlay-ma30');
    const ys = line
      .getAttribute('points')
      .split(' ')
      .map((point) => parseFloat(point.split(',')[1]));
    const gridlines = Array.from(
      container.querySelectorAll('line.chart-grid-line:not(.chart-grid-line-month):not(.chart-grid-line-base)')
    );
    const top = Math.min(...gridlines.map((el) => parseFloat(el.getAttribute('y1'))));
    const bottom = Math.max(...gridlines.map((el) => parseFloat(el.getAttribute('y1'))));
    // Far above the prices (100 to 150), the 900 to 1000 average still draws
    // inside the gridlines, and the top tick reads at or above it.
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(top);
    expect(Math.max(...ys)).toBeLessThanOrEqual(bottom);
    const tickValue = (label) => {
      const match = /^([\d.]+)([kmb]?)$/.exec(label);
      return parseFloat(match[1]) * { k: 1e3, m: 1e6, b: 1e9 }[match[2]] || parseFloat(match[1]);
    };
    const axisLabels = Array.from(container.querySelectorAll('text.chart-text'))
      .filter((el) => el.getAttribute('x') === '40')
      .map((el) => ({ y: parseFloat(el.getAttribute('y')), value: tickValue(el.textContent) }));
    expect(Math.max(...axisLabels.map((t) => t.value))).toBeGreaterThanOrEqual(1000);
  });

  it('drops the per-day dots on a dense series and keeps the end marker', async () => {
    const data = quarter();
    api.getItemHistory.mockResolvedValue({ data: { points: data.points, overlays: data.overlays } });
    const { container } = render(<ItemHistoryChart itemId={4151} />);
    await screen.findByRole('img');
    expect(container.querySelectorAll('.history-price-dot').length).toBe(0);
    expect(container.querySelectorAll('.history-price-dot-last').length).toBe(1);
  });

  // Issue #1121: the dots' negative case alone let a chart that never draws a
  // dot pass. A short series draws one per day, and the threshold is inclusive.
  it('draws a dot on every day of a short series beside the end marker', async () => {
    api.getItemHistory.mockResolvedValue({ data: { points: POINTS, overlays: OVERLAYS } });
    const { container } = render(<ItemHistoryChart itemId={4151} />);
    await screen.findByRole('img');
    expect(container.querySelectorAll('.history-price-dot')).toHaveLength(POINTS.length);
    expect(container.querySelectorAll('.history-price-dot-last')).toHaveLength(1);
  });

  it('draws the per-day dots at the threshold and drops them one day past it', async () => {
    const days = (length) =>
      Array.from({ length }, (_, i) => ({
        day: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
        price: 100 + i,
        volume: 10
      }));
    // MAX_DOTTED_POINTS is 40: 40 points still draw a dot each, 41 do not.
    api.getItemHistory.mockResolvedValue({ data: { points: days(40) } });
    const atThreshold = render(<ItemHistoryChart itemId={4151} />);
    await screen.findByRole('img');
    expect(atThreshold.container.querySelectorAll('.history-price-dot')).toHaveLength(40);
    atThreshold.unmount();

    api.getItemHistory.mockResolvedValue({ data: { points: days(41) } });
    const pastThreshold = render(<ItemHistoryChart itemId={4151} />);
    await screen.findByRole('img');
    expect(pastThreshold.container.querySelectorAll('.history-price-dot')).toHaveLength(0);
    expect(pastThreshold.container.querySelectorAll('.history-price-dot-last')).toHaveLength(1);
  });

  it('keeps the overlays aligned with the drawn points when more than 90 days arrive', async () => {
    const data = quarter();
    const five = Array.from({ length: 5 }, (_, i) => ({
      day: new Date(Date.UTC(2026, 11, 19 + i)).toISOString().slice(0, 10),
      price: 2000 + i,
      volume: 1
    }));
    const ma30 = Array.from({ length: 95 }, (_, i) => (i + 1 < 30 ? null : 5000 + i));
    api.getItemHistory.mockResolvedValue({
      data: {
        points: [...data.points, ...five],
        days_stored: 95,
        overlays: { ma30, ma90: [], ma200: [], median90: [] }
      }
    });
    const { container } = render(<ItemHistoryChart itemId={4151} />);
    fireEvent.click(await screen.findByRole('button', { name: '30-day MA' }));
    const entry = Array.from(container.querySelectorAll('.legend-item')).find((el) =>
      el.textContent.includes('30-day MA')
    );
    // The latest day is the 95th; its average is the 95th value, not the 90th.
    expect(entry).toHaveTextContent(`30-day MA${formatNumber(5094, { compact: true })}`);
    expect(container.querySelectorAll('.history-vol-bar').length).toBe(90);
  });

  it('notes while history is still collecting', async () => {
    vi.useFakeTimers();
    try {
      api.getItemHistory.mockResolvedValue({ data: { points: POINTS.slice(0, 3), overlays: OVERLAYS } });
      render(<ItemHistoryChart itemId={4151} />);
      // A series under five days is fetched once more before it is drawn: the
      // first answer schedules the follow-up, the second draws the chart.
      await act(async () => {});
      expect(screen.queryByRole('img')).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1500);
      });
      expect(api.getItemHistory).toHaveBeenCalledTimes(2);
      expect(
        screen.getByText('Collecting history… — only 3 days recorded so far.')
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('an empty series draws the empty state, not a chart', async () => {
    vi.useFakeTimers();
    try {
      api.getItemHistory.mockResolvedValue({ data: { points: [] } });
      const { container } = render(<ItemHistoryChart itemId={4151} />);
      // An empty first answer is under five days too: the follow-up asks once
      // more, and its empty answer is what draws the empty state.
      await act(async () => {});
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1500);
      });
      expect(api.getItemHistory).toHaveBeenCalledTimes(2);
      expect(
        screen.getByText('No price history recorded yet — snapshots are taken while the app runs.')
      ).toBeInTheDocument();
      expect(screen.queryByRole('img')).toBeNull();
      expect(container.querySelector('.history-chart-empty')).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a Retry that answers under five days asks its own follow-up read', async () => {
    vi.useFakeTimers();
    try {
      api.getItemHistory
        .mockRejectedValueOnce(new Error('The price source did not answer.'))
        .mockResolvedValueOnce({ data: { points: POINTS.slice(0, 3), overlays: OVERLAYS } })
        .mockResolvedValueOnce({ data: { points: POINTS.slice(0, 4), overlays: OVERLAYS } });
      render(<ItemHistoryChart itemId={4151} />);
      await act(async () => {});
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await act(async () => {});
      expect(api.getItemHistory).toHaveBeenCalledTimes(2);
      // The Retry's three points are not drawn yet: its follow-up is pending.
      expect(screen.queryByRole('img')).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1500);
      });
      expect(api.getItemHistory).toHaveBeenCalledTimes(3);
      // The follow-up's four points are drawn, not the Retry's three.
      expect(screen.getByRole('img')).toBeInTheDocument();
      expect(
        screen.getByText('Collecting history… — only 4 days recorded so far.')
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('loading is the shape of the chart, hidden from assistive technology behind one status', () => {
    api.getItemHistory.mockReturnValue(new Promise(() => {}));
    const { container } = render(<ItemHistoryChart itemId={4151} />);
    const status = screen.getByRole('status', { name: 'Loading price history' });
    expect(status).toHaveTextContent('Loading price history…');
    expect(container.querySelector('.chart-skeleton')).toHaveAttribute('aria-hidden', 'true');
    expect(container.querySelector('.chart-skeleton-plot')).not.toBeNull();
  });

  it('a failed history read offers the shared ErrorState with a Retry', async () => {
    api.getItemHistory.mockRejectedValue(new Error('The price source did not answer.'));
    render(<ItemHistoryChart itemId={4151} />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The price source did not answer.');
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('retrying a failed read asks again and draws the chart when it answers', async () => {
    api.getItemHistory.mockRejectedValueOnce(new Error('The price source did not answer.'));
    api.getItemHistory.mockResolvedValue({ data: { points: POINTS } });
    render(<ItemHistoryChart itemId={4151} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('img')).toBeInTheDocument();
    expect(api.getItemHistory).toHaveBeenCalledTimes(2);
  });

  it('a retry that fails again keeps the error visible and stays retryable', async () => {
    api.getItemHistory.mockRejectedValue(new Error('The price source did not answer.'));
    render(<ItemHistoryChart itemId={4151} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(api.getItemHistory).toHaveBeenCalledTimes(2);
    expect(await screen.findByRole('alert')).toHaveTextContent('The price source did not answer.');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('a chart without ranges shows no range chips, asks the legacy view, and draws the last 90 days', async () => {
    const data = quarter();
    api.getItemHistory.mockResolvedValue({ data: { points: data.points, overlays: data.overlays } });
    const { container } = render(<ItemHistoryChart itemId={4151} />);
    await screen.findByRole('img');
    expect(api.getItemHistory).toHaveBeenCalledWith(4151);
    expect(screen.queryByRole('group', { name: 'Chart range' })).not.toBeInTheDocument();
    expect(container.querySelectorAll('.history-vol-bar').length).toBe(90);
    expect(screen.getByRole('img')).toHaveAccessibleName(/last 90 days/);
  });

  it('offers the ranges the route answers, shortest first, inside its 400-day ceiling', () => {
    expect(CHART_RANGES.map((entry) => `${entry.label}=${entry.days}`)).toEqual([
      '7D=7',
      '1M=30',
      '3M=90',
      '6M=180',
      '1Y=365'
    ]);
  });

  it('offers a chip per range, fetches each one its own window, and draws that answer', async () => {
    const data = quarter();
    api.getItemHistory.mockImplementation((_itemId, params) =>
      Promise.resolve(ranged(data, params ? params.days : null))
    );
    const { container } = render(<ItemHistoryChart itemId={4151} ranges={CHART_RANGES} />);
    await screen.findByRole('img');
    const group = () => screen.getByRole('group', { name: 'Chart range' });
    // The longest range is asked first, with its own days.
    expect(within(group()).getAllByRole('button')).toHaveLength(5);
    expect(api.getItemHistory).toHaveBeenCalledWith(4151, { days: 365 });
    expect(within(group()).getByRole('button', { name: '1Y' })).toHaveAttribute('aria-pressed', 'true');
    // The stored series answers the 1Y ask with its 90 days, drawn whole.
    expect(container.querySelectorAll('.history-vol-bar').length).toBe(90);
    expect(screen.getByRole('img')).toHaveAccessibleName(/last 90 days/);

    // Another chip is another read, of its own window, drawn whole.
    fireEvent.click(within(group()).getByRole('button', { name: '7D' }));
    await waitFor(() => expect(container.querySelectorAll('.history-vol-bar').length).toBe(7));
    expect(api.getItemHistory).toHaveBeenLastCalledWith(4151, { days: 7 });
    expect(within(group()).getByRole('button', { name: '7D' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(group()).getByRole('button', { name: '1Y' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('img')).toHaveAccessibleName(/last 7 days/);

    fireEvent.click(within(group()).getByRole('button', { name: '1M' }));
    await waitFor(() => expect(container.querySelectorAll('.history-vol-bar').length).toBe(30));
    expect(api.getItemHistory).toHaveBeenLastCalledWith(4151, { days: 30 });
    expect(screen.getByRole('img')).toHaveAccessibleName(/last 30 days/);
  });

  it('a range ask in flight keeps the previous range drawn with a quiet loading note', async () => {
    const data = quarter();
    let release;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    api.getItemHistory.mockResolvedValueOnce(ranged(data, 365)).mockReturnValueOnce(pending);
    const { container } = render(<ItemHistoryChart itemId={4151} ranges={CHART_RANGES} />);
    await screen.findByRole('img');
    expect(container.querySelectorAll('.history-vol-bar').length).toBe(90);

    fireEvent.click(within(screen.getByRole('group', { name: 'Chart range' })).getByRole('button', { name: '7D' }));
    // The previous range stays drawn — no skeleton, a quiet note.
    expect(container.querySelector('.chart-skeleton')).toBeNull();
    expect(container.querySelectorAll('.history-vol-bar').length).toBe(90);
    expect(screen.getByText('Loading the 7D history…')).toHaveAttribute('role', 'status');

    release(ranged(data, 7));
    await waitFor(() => expect(container.querySelectorAll('.history-vol-bar').length).toBe(7));
    expect(screen.queryByText('Loading the 7D history…')).toBeNull();
  });

  it('a failed range ask keeps the previous range drawn and offers its own Retry', async () => {
    const data = quarter();
    api.getItemHistory
      .mockResolvedValueOnce(ranged(data, 365))
      .mockRejectedValueOnce(new Error('The price source did not answer.'));
    const { container } = render(<ItemHistoryChart itemId={4151} ranges={CHART_RANGES} />);
    await screen.findByRole('img');
    fireEvent.click(within(screen.getByRole('group', { name: 'Chart range' })).getByRole('button', { name: '7D' }));
    // The 1Y answer stays drawn; the failure is the ask's own, retryable.
    await screen.findByRole('alert');
    expect(container.querySelectorAll('.history-vol-bar').length).toBe(90);
    expect(screen.getByRole('alert')).toHaveTextContent('The price source did not answer.');
    expect(within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' })).toBeInTheDocument();

    api.getItemHistory.mockResolvedValueOnce(ranged(data, 7));
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(container.querySelectorAll('.history-vol-bar').length).toBe(7));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.getItemHistory).toHaveBeenLastCalledWith(4151, { days: 7 });
  });

  it('a ranged answer draws all of its points, the archive’s intraday rows included', async () => {
    // Seven days answered hourly: eight captures a day, a point with no `day`
    // and no volume — the archive's own shape.
    const points = Array.from({ length: 7 * 8 }, (_, i) => {
      const at = new Date(Date.UTC(2026, 11, 12 + Math.floor(i / 8), (i % 8) * 3)).toISOString();
      return {
        at,
        kind: 'latest',
        price: 1000 + i,
        capturedAt: at,
        buy: 1000 + i,
        sell: 1002 + i,
        age: { at, age_seconds: 60 }
      };
    });
    api.getItemHistory.mockResolvedValue({
      data: {
        points,
        days_stored: 90,
        range: { days: 7, from: points[0].at, to: points[points.length - 1].at },
        gaps: [],
        sources: { archive: { points: points.length, first: points[0].at, last: points[points.length - 1].at } },
        overlays: { ma30: [], ma90: [], ma200: [], median90: [] }
      }
    });
    const { container } = render(<ItemHistoryChart itemId={4151} ranges={CHART_RANGES} />);
    await screen.findByRole('img');
    // 56 points drawn whole — never cut to the 7 asked days.
    expect(container.querySelectorAll('.history-vol-bar').length).toBe(56);
    // The name says the days the window spans, not the points it draws.
    expect(screen.getByRole('img')).toHaveAccessibleName(/last 7 days/);
    // An intraday point has no volume: the legend reads the em dash, never a 0.
    const volume = Array.from(container.querySelectorAll('.legend-item')).find((el) =>
      el.textContent.includes('Volume')
    );
    expect(volume).toHaveTextContent('—');
  });

  it('the overlays arrive aligned with their range, so they stay aligned with the drawn points', async () => {
    const data = quarter();
    api.getItemHistory.mockImplementation((_itemId, params) =>
      Promise.resolve(ranged(data, params ? params.days : null))
    );
    const { container } = render(<ItemHistoryChart itemId={4151} ranges={CHART_RANGES} />);
    await screen.findByRole('img');
    fireEvent.click(await screen.findByRole('button', { name: '30-day MA' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Chart range' })).getByRole('button', { name: '1M' }));
    await waitFor(() => expect(container.querySelectorAll('.history-vol-bar').length).toBe(30));
    // The 1M answer carries its own overlays over its own window: the latest
    // day's average is the answer's last value (the full series' 90th), not
    // the 30th.
    const entry = Array.from(container.querySelectorAll('.legend-item')).find((el) =>
      el.textContent.includes('30-day MA')
    );
    expect(entry).toHaveTextContent(`30-day MA${formatNumber(89, { compact: true })}`);
  });

  it('opens on the caller’s default range and fetches its window', async () => {
    const data = quarter();
    api.getItemHistory.mockImplementation((_itemId, params) =>
      Promise.resolve(ranged(data, params ? params.days : null))
    );
    const { container } = render(<ItemHistoryChart itemId={4151} ranges={CHART_RANGES} defaultRange="1m" />);
    await screen.findByRole('img');
    expect(api.getItemHistory).toHaveBeenCalledWith(4151, { days: 30 });
    expect(container.querySelectorAll('.history-vol-bar').length).toBe(30);
    expect(
      within(screen.getByRole('group', { name: 'Chart range' })).getByRole('button', { name: '1M' })
    ).toHaveAttribute('aria-pressed', 'true');
  });

  // Issue #1056: a ranged answer carries `gaps` (spans of UTC days with no
  // stored point). The chart must not swallow them: each span is a visible
  // unknown stretch carrying its date span, and the chart's accessible
  // description names every gap.
  it('draws one labelled unknown stretch per gap and names the gaps in its description', async () => {
    const points = [
      { day: '2026-01-01', price: 100, volume: 10 },
      { day: '2026-01-02', price: 110, volume: 12 },
      { day: '2026-01-06', price: 120, volume: 14 },
      { day: '2026-01-07', price: 130, volume: 16 },
      { day: '2026-01-11', price: 140, volume: 18 }
    ];
    api.getItemHistory.mockResolvedValue({
      data: {
        points,
        overlays: OVERLAYS,
        gaps: [
          { from: '2026-01-03', to: '2026-01-05', days: 3, kind: 'no stored data' },
          { from: '2026-01-08', to: '2026-01-10', days: 3, kind: 'no stored data' }
        ]
      }
    });
    const { container } = render(<ItemHistoryChart itemId={4151} />);
    const chart = await screen.findByRole('img');

    expect(container.querySelectorAll('.chart-gap-band')).toHaveLength(2);
    const labels = Array.from(container.querySelectorAll('.chart-gap-label')).map((el) => el.textContent);
    expect(labels).toHaveLength(2);
    expect(labels[0]).toContain(formatChartDay('2026-01-03'));
    expect(labels[0]).toContain(formatChartDay('2026-01-05'));
    expect(labels[1]).toContain(formatChartDay('2026-01-08'));
    expect(labels[1]).toContain(formatChartDay('2026-01-10'));

    expect(chart).toHaveAccessibleDescription(/Jan 3.*Jan 5.*Jan 8.*Jan 10/);

    // The price line is not drawn across a gap: two unbroken runs between the
    // two gaps (the last day stands alone, so it draws no line).
    expect(container.querySelectorAll('.history-price-line')).toHaveLength(2);
  });

  it('a series without gaps draws no gap element', async () => {
    api.getItemHistory.mockResolvedValue({ data: { points: POINTS, overlays: OVERLAYS } });
    const { container } = render(<ItemHistoryChart itemId={4151} />);
    await screen.findByRole('img');
    expect(container.querySelectorAll('.chart-gap-band')).toHaveLength(0);
    expect(container.querySelectorAll('.chart-gap-label')).toHaveLength(0);
  });

  // Issue #1121: the description prints the inclusive day count the chart
  // derives, not the count the answer served: a stale served value never
  // reaches it, and a one-day gap reads "1 day".
  it('the description counts a gap’s days inclusively', async () => {
    const points = [
      { day: '2026-01-01', price: 100, volume: 10 },
      { day: '2026-01-02', price: 110, volume: 12 },
      { day: '2026-01-06', price: 120, volume: 14 },
      { day: '2026-01-08', price: 130, volume: 16 },
      { day: '2026-01-09', price: 140, volume: 18 }
    ];
    api.getItemHistory.mockResolvedValue({
      data: {
        points,
        overlays: OVERLAYS,
        // Deliberately not the true spans: the chart recomputes every count.
        gaps: [
          { from: '2026-01-03', to: '2026-01-05', days: 99, kind: 'no stored data' },
          { from: '2026-01-07', to: '2026-01-07', days: 99, kind: 'no stored data' }
        ]
      }
    });
    render(<ItemHistoryChart itemId={4151} />);
    const chart = await screen.findByRole('img');
    expect(chart).toHaveAccessibleDescription(/Jan 3, 2026 to Jan 5, 2026 \(3 days\)/);
    expect(chart).toHaveAccessibleDescription(/Jan 7, 2026 \(1 day\)/);
  });

  it('counts a gap clipped by the pressed range over the drawn days only', async () => {
    const data = quarter();
    // Each range is its own read: the route answers the window's own points
    // and, clipped to it, the window's gaps. Even a served gap wider than its
    // window is narrowed to the answer's range here, so it is counted over
    // the drawn days only.
    api.getItemHistory.mockImplementation((_itemId, params) => {
      const days = params ? params.days : null;
      const first =
        days == null ? data.points[0].day : data.points[Math.max(0, data.points.length - days)].day;
      return Promise.resolve({
        data: {
          points: data.points.filter((p) => p.day >= first),
          overlays: null,
          gaps: [{ from: '2026-12-09', to: '2026-12-14', days: 6, kind: 'no stored data' }],
          ...(days != null
            ? {
                range: {
                  days,
                  from: `${first}T00:00:00.000Z`,
                  to: `${data.points[data.points.length - 1].day}T00:00:00.000Z`
                }
              }
            : {})
        }
      });
    });
    render(<ItemHistoryChart itemId={4151} ranges={CHART_RANGES} />);
    const chart = await screen.findByRole('img');
    // The 1Y window opens on the series' first day: the whole gap.
    expect(chart).toHaveAccessibleDescription(/Dec 9, 2026 to Dec 14, 2026 \(6 days\)/);

    fireEvent.click(
      within(screen.getByRole('group', { name: 'Chart range' })).getByRole('button', { name: '7D' })
    );
    // The 7-day window is Dec 12 to Dec 18: the served span is narrowed to
    // Dec 12-14 and recounted.
    await waitFor(() =>
      expect(screen.getByRole('img')).toHaveAccessibleDescription(
        /Dec 12, 2026 to Dec 14, 2026 \(3 days\)/
      )
    );
  });

  it('draws only the gaps inside the pressed range', async () => {
    const data = quarter();
    const gaps = [
      { from: '2026-09-21', to: '2026-09-22', days: 2, kind: 'no stored data' },
      { from: '2026-12-16', to: '2026-12-17', days: 2, kind: 'no stored data' }
    ];
    // Each range is its own read, and the route answers the window's own
    // points and its own gaps: the 1Y ask carries both gaps, the 7D ask only
    // the December one. The client still clamps a served gap to the drawn
    // span, so one reaching past the window shades its edge only.
    api.getItemHistory.mockImplementation((_itemId, params) => {
      const days = params ? params.days : null;
      const first =
        days == null ? data.points[0].day : data.points[Math.max(0, data.points.length - days)].day;
      return Promise.resolve({
        data: {
          points: data.points.filter(
            (p) => p.day >= first && !gaps.some((g) => p.day >= g.from && p.day <= g.to)
          ),
          overlays: null,
          gaps: gaps.filter((g) => g.to >= first)
        }
      });
    });
    const { container } = render(<ItemHistoryChart itemId={4151} ranges={CHART_RANGES} />);
    await screen.findByRole('img');
    expect(container.querySelectorAll('.chart-gap-band')).toHaveLength(2);

    fireEvent.click(within(screen.getByRole('group', { name: 'Chart range' })).getByRole('button', { name: '7D' }));
    // The September gap is outside the 7D window, so its own answer does not
    // carry it; the December one is in.
    await waitFor(() => expect(container.querySelectorAll('.chart-gap-band')).toHaveLength(1));
  });

  // Issue #1102, tail 1: in a dense chart a gap band is only a few pixels
  // wide, so its date span never fits inside it. Hatching alone does not name
  // the stretch: a sighted user must still be able to read which days are
  // missing somewhere on the chart.
  it('names a gap on screen when its band is too narrow for the span', async () => {
    const end = Date.UTC(2026, 2, 31);
    const days = Array.from({ length: 90 }, (_, i) =>
      new Date(end - (89 - i) * 86400000).toISOString().slice(0, 10)
    );
    const gap = { from: '2026-02-10', to: '2026-02-12', days: 3, kind: 'no stored data' };
    const points = days
      .filter((day) => day < gap.from || day > gap.to)
      .map((day, i) => ({ day, price: 1000 + i, volume: 100 + i }));
    api.getItemHistory.mockResolvedValue({ data: { points, overlays: OVERLAYS, gaps: [gap] } });
    const { container } = render(<ItemHistoryChart itemId={4151} />);
    await screen.findByRole('img');

    // The SVG's <title> is not visible text: read the drawn text and notes.
    const visibleText = Array.from(container.querySelectorAll('.history-chart svg text, .history-chart p'))
      .map((el) => el.textContent)
      .join(' | ');
    expect(visibleText).toContain(formatChartDay(gap.from));
  });

  // Issue #1102, tail 2: ItemHistoryChart cut every gap to the drawn points'
  // day span, so a gap ending before the first point or starting after the
  // last was dropped - a range whose data stops early read as if it reached
  // the end. The ranged answer carries the requested window in `range`.
  it('keeps a leading and a trailing gap: both are shaded and named', async () => {
    const days = ['2026-01-10', '2026-01-11', '2026-01-12', '2026-01-13', '2026-01-14', '2026-01-15'];
    const points = days.map((day, i) => ({ day, price: 100 + i, volume: 10 + i }));
    const gaps = [
      { from: '2026-01-01', to: '2026-01-09', days: 9, kind: 'no stored data' },
      { from: '2026-01-16', to: '2026-01-20', days: 5, kind: 'no stored data' }
    ];
    api.getItemHistory.mockResolvedValue({
      data: {
        points,
        overlays: OVERLAYS,
        gaps,
        range: { days: 20, from: '2026-01-01T00:00:00.000Z', to: '2026-01-20T23:59:59.999Z' }
      }
    });
    const { container } = render(<ItemHistoryChart itemId={4151} />);
    const chart = await screen.findByRole('img');

    const bands = Array.from(container.querySelectorAll('.chart-gap-band'));
    expect(bands).toHaveLength(2);
    // The leading band starts at the plot's left edge, the trailing one ends
    // at its right edge, and neither is squeezed to a token sliver.
    expect(parseFloat(bands[0].getAttribute('x'))).toBe(48);
    expect(parseFloat(bands[0].getAttribute('width'))).toBeGreaterThan(100);
    const trailingEnd =
      parseFloat(bands[1].getAttribute('x')) + parseFloat(bands[1].getAttribute('width'));
    expect(trailingEnd).toBeCloseTo(746, 0);
    expect(parseFloat(bands[1].getAttribute('width'))).toBeGreaterThan(50);

    expect(chart).toHaveAccessibleDescription(
      new RegExp(
        `${formatDateLong('2026-01-01')} to ${formatDateLong('2026-01-09')}.*` +
          `${formatDateLong('2026-01-16')} to ${formatDateLong('2026-01-20')}`
      )
    );
  });

  // Issue #1102, tail 3: the price line breaks at a gap but the moving
  // averages were split only at null values, so an average ran straight
  // across an outage.
  it('breaks an average line across a gap, as the price line does', async () => {
    const days = ['2026-01-01', '2026-01-02', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09'];
    const points = days.map((day, i) => ({ day, price: 100 + i * 10, volume: 10 + i }));
    const overlays = { ma30: [110, 120, 130, 140, 150, 160], ma90: [], ma200: [], median90: [] };
    const gaps = [{ from: '2026-01-03', to: '2026-01-05', days: 3, kind: 'no stored data' }];
    api.getItemHistory.mockResolvedValue({ data: { points, overlays, gaps } });
    const { container } = render(<ItemHistoryChart itemId={4151} />);
    fireEvent.click(await screen.findByRole('button', { name: '30-day MA' }));

    // One unbroken polyline per stretch: the gap splits the average too.
    expect(container.querySelectorAll('polyline.chart-overlay-ma30')).toHaveLength(2);
  });
});
