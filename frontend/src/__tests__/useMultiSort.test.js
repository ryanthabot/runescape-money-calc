import { describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useMultiSort, sortKeysToString } from '../components/useMultiSort';

const DEFAULT_SORT = [{ name: 'name', direction: 'asc' }];

describe('useMultiSort', () => {
  it('cycles a column desc → asc → removed', () => {
    const onChange = vi.fn();
    const { result } = renderHook(() => useMultiSort(DEFAULT_SORT, onChange));

    act(() => result.current.handleHeaderClick('volume'));
    expect(result.current.sortKeys).toEqual([
      { name: 'volume', direction: 'desc' },
      { name: 'name', direction: 'asc' },
    ]);

    act(() => result.current.handleHeaderClick('volume'));
    expect(result.current.sortKeys[0]).toEqual({ name: 'volume', direction: 'asc' });

    act(() => result.current.handleHeaderClick('volume'));
    expect(result.current.sortKeys).toEqual([{ name: 'name', direction: 'asc' }]);
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it('promotes a secondary key back to primary', () => {
    const { result } = renderHook(() => useMultiSort(DEFAULT_SORT));
    act(() => result.current.handleHeaderClick('volume'));
    act(() => result.current.handleHeaderClick('profit'));
    expect(result.current.sortKeys.map((k) => k.name)).toEqual(['profit', 'volume', 'name']);

    act(() => result.current.handleHeaderClick('volume'));
    expect(result.current.sortKeys.map((k) => k.name)).toEqual(['volume', 'profit', 'name']);
    expect(result.current.sortKeys[0].direction).toBe('desc');
  });

  it('reset restores the default sort', () => {
    const onChange = vi.fn();
    const { result } = renderHook(() => useMultiSort(DEFAULT_SORT, onChange));

    act(() => result.current.handleHeaderClick('volume'));
    expect(result.current.isDefault).toBe(false);

    act(() => result.current.reset());
    expect(result.current.sortKeys).toEqual(DEFAULT_SORT);
    expect(result.current.isDefault).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('reports aria-sort for sorted columns only', () => {
    const { result } = renderHook(() => useMultiSort(DEFAULT_SORT));
    expect(result.current.ariaSort('name')).toBe('ascending');
    expect(result.current.ariaSort('volume')).toBeUndefined();

    act(() => result.current.handleHeaderClick('volume'));
    expect(result.current.ariaSort('volume')).toBe('descending');

    act(() => result.current.handleHeaderClick('volume'));
    expect(result.current.ariaSort('volume')).toBe('ascending');
  });

  it('serializes the stack for the API', () => {
    expect(
      sortKeysToString([
        { name: 'name', direction: 'asc' },
        { name: 'volume', direction: 'desc' },
      ])
    ).toBe('-name,volume');
  });
});
