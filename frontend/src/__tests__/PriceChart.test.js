import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import * as api from '../api';
import { ItemHistoryChart, OVERLAY_DASH } from '../components/PriceChart';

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

describe('PriceChart', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getApiErrorMessage.mockImplementation((err, fallback) => err?.message || fallback);
  });

  it('renders as before for plain points', async () => {
    api.getItemHistory.mockResolvedValue({ data: { points: POINTS } });
    render(<ItemHistoryChart itemId={4151} />);
    await screen.findByRole('img');
    expect(screen.getByText('Price (gp)')).toBeInTheDocument();
  });

  it('shows disabled toggles with reasons', async () => {
    api.getItemHistory.mockResolvedValue({ data: { points: POINTS, days_stored: 2, overlays: OVERLAYS } });
    render(<ItemHistoryChart itemId={4151} />);
    expect(await screen.findByRole('group', { name: 'Chart overlays' })).toBeInTheDocument();
    expect(screen.getAllByText(/Needs 90 days of history; 2 recorded/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Needs 200 days of history; 2 recorded/i)).toBeInTheDocument();
  });

  it('pressing 30-day MA adds the line and legend entry and removes on second press', async () => {
    api.getItemHistory.mockResolvedValue({ data: { points: POINTS, days_stored: 2, overlays: { ma30: [null, null, null, 120, 130, 140], ma90: [null, null, null, null, null, null], ma200: [null, null, null, null, null, null], median90: [null, null, null, null, null, null] } } });
    const { container } = render(<ItemHistoryChart itemId={4151} />);
    const btn = await screen.findByRole('button', { name: '30-day MA' });
    expect(btn).not.toBeDisabled();
    fireEvent.click(btn);
    expect(container.querySelector('.chart-overlay-ma30')).not.toBeNull();
    expect(Array.from(container.querySelectorAll('.legend-item')).some((el) => el.textContent.includes('30-day MA'))).toBe(true);
    fireEvent.click(btn);
    expect(container.querySelector('.chart-overlay-ma30')).toBeNull();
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
    api.getItemHistory.mockResolvedValue({ data: { points: POINTS, days_stored: 30, overlays: { ma30: [null, null, null, 120, 130, 140], ma90: [null, null, null, null, null, null], ma200: [null, null, null, null, null, null], median90: [null, null, null, null, null, null] } } });
    render(<ItemHistoryChart itemId={4151} />);
    const btn = await screen.findByRole('button', { name: '30-day MA' });
    fireEvent.click(btn);
    expect(await screen.findByText('Averages use the days recorded; the app records a day when it runs.')).toBeInTheDocument();
  });

  it('calls getItemHistory once', async () => {
    api.getItemHistory.mockResolvedValue({ data: { points: POINTS } });
    render(<ItemHistoryChart itemId={4151} />);
    await screen.findByRole('img');
    expect(api.getItemHistory).toHaveBeenCalledTimes(1);
  });


  const allOnOverlays = {
    ma30: [null, null, null, 1, 2, 3],
    ma90: [null, null, null, 1, 2, 3],
    ma200: [null, null, null, 1, 2, 3],
    median90: [null, null, null, 1, 2, 3]
  };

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
    for (const label of ['30-day MA', '90-day MA', '200-day MA', '90-day median']) {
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
      if (OVERLAY_DASH[key]) {
        expect(line.getAttribute('stroke-dasharray')).toBe(OVERLAY_DASH[key]);
      } else {
        expect(line.getAttribute('stroke-dasharray')).toBeNull();
      }
    }
  });

  it('turning all four toggles on keeps a single getItemHistory call', async () => {
    api.getItemHistory.mockResolvedValue({
      data: { points: POINTS, days_stored: 6, overlays: allOnOverlays }
    });
    render(<ItemHistoryChart itemId={4151} />);
    for (const label of ['30-day MA', '90-day MA', '200-day MA', '90-day median']) {
      fireEvent.click(await screen.findByRole('button', { name: label }));
    }
    expect(api.getItemHistory).toHaveBeenCalledTimes(1);
  });
});