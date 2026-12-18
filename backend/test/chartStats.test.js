const { movingAverage, median, buildOverlays } = require('../src/services/chartStats');

describe('chartStats.movingAverage', () => {
  it('is all null for a series shorter than n', () => {
    expect(movingAverage([1, 2, 3], 5)).toEqual([null, null, null]);
  });

  it('has the mean at exactly n points', () => {
    expect(movingAverage([1, 2, 3, 4], 3)).toEqual([null, null, 2, 3]);
  });

  it('averages stored points (gaps are omitted days)', () => {
    // 4 stored points, window 2
    expect(movingAverage([10, 20, 30, 40], 2)).toEqual([null, 15, 25, 35]);
  });
});

describe('chartStats.median', () => {
  it('odd count', () => {
    expect(median([1, 2, 3])).toBe(2);
  });
  it('even count', () => {
    expect(median([1, 2, 3, 4])).toBe(2.5);
  });
});

describe('chartStats.buildOverlays', () => {
  it('returns null arrays under windows', () => {
    const series = Array.from({ length: 40 }, (_, i) => ({ day: `d${i}`, price: i + 1 }));
    const overlays = buildOverlays(series);
    expect(overlays.ma30.filter((v) => v !== null).length).toBe(11);
    expect(overlays.ma90.every((v) => v === null)).toBe(true);
    expect(overlays.ma200.every((v) => v === null)).toBe(true);
    expect(overlays.median90.every((v) => v === null)).toBe(true);
  });

  it('has all four on the last point with 200 days', () => {
    const series = Array.from({ length: 200 }, (_, i) => ({ day: `d${i}`, price: (i % 5) + 1 }));
    const overlays = buildOverlays(series);
    expect(overlays.ma30.at(-1)).not.toBeNull();
    expect(overlays.ma90.at(-1)).not.toBeNull();
    expect(overlays.ma200.at(-1)).not.toBeNull();
    expect(overlays.median90.at(-1)).not.toBeNull();
  });
});