/*!
 * RuneScape experience curve — isomorphic (Node CJS + browser/ESM default import).
 *
 * The standard curve: the experience needed for level L is the running sum,
 * over l = 1 .. L-1, of floor(l + 300 * 2^(l/7)), divided by 4 and floored:
 *
 *   xp(L) = floor( (1/4) * sum_{l=1}^{L-1} floor(l + 300 * 2^(l/7)) )
 *
 * Each term is floored before it is added and the sum is divided once at the
 * end: flooring after the division instead would read level 10 as 1,151 XP
 * rather than the wiki's 1,154. The running sum is kept in BigInt, so the
 * higher virtual levels stay exact.
 *
 * Valid input ranges:
 *   level  integer 1 .. MAX_LEVEL (304)
 *   xp     integer 0 .. MAX_XP (Number.MAX_SAFE_INTEGER)
 * MAX_LEVEL is the last level whose requirement still fits MAX_XP exactly.
 *
 * What it does not cover: per-skill level caps (a skill's own real or virtual
 * maximum), boosted levels (a temporary boost has no XP of its own), or any
 * training rates or costs (XP per hour, cost per XP) — those belong to the
 * calculators that read this curve, not to the curve itself.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.XpCurve = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_XP = Number.MAX_SAFE_INTEGER;

  // LEVEL_XP[level] is the XP needed to be that level; built once, in order,
  // until the next requirement no longer fits a safe integer.
  const LEVEL_XP = (function () {
    const table = [0, 0];
    let sum = 0n;
    for (let level = 2; ; level++) {
      const l = level - 1;
      sum += BigInt(Math.floor(l + 300 * Math.pow(2, l / 7)));
      const xp = sum / 4n;
      if (xp > BigInt(MAX_XP)) break;
      table.push(Number(xp));
    }
    return table;
  })();

  const MAX_LEVEL = LEVEL_XP.length - 1;

  function assertXp(value, name) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new TypeError(`${name} must be a number`);
    }
    if (!Number.isInteger(value)) {
      throw new TypeError(`${name} must be a whole number of XP`);
    }
    if (value < 0 || value > MAX_XP) {
      throw new RangeError(`${name} must be between 0 and ${MAX_XP}`);
    }
    return value;
  }

  function assertLevel(value, name) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new TypeError(`${name} must be a number`);
    }
    if (!Number.isInteger(value)) {
      throw new TypeError(`${name} must be a whole level`);
    }
    if (value < 1 || value > MAX_LEVEL) {
      throw new RangeError(`${name} must be between 1 and ${MAX_LEVEL}`);
    }
    return value;
  }

  /** XP needed to be `level` (an integer from 1 to MAX_LEVEL); level 1 is 0. */
  function xpForLevel(level) {
    assertLevel(level, 'level');
    return LEVEL_XP[level];
  }

  /** The level an XP total has reached (1 to MAX_LEVEL); partway XP keeps the level. */
  function levelForXp(xp) {
    assertXp(xp, 'xp');
    let low = 1;
    let high = MAX_LEVEL;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (LEVEL_XP[mid] <= xp) low = mid; else high = mid - 1;
    }
    return low;
  }

  function targetXp(target) {
    if (typeof target === 'number') return assertXp(target, 'target xp');
    if (
      target &&
      typeof target === 'object' &&
      !Array.isArray(target) &&
      Object.keys(target).length === 1 &&
      'level' in target
    ) {
      return xpForLevel(target.level);
    }
    throw new TypeError('target must be an XP total or { level }');
  }

  /**
   * Exact XP between a current XP total and a target.
   *
   *   xpBetween(1000000, 2000000)      -> 1000000      (XP to XP)
   *   xpBetween(1000000, { level: 99 }) -> 12034431     (XP to the start of level 99)
   *
   * The result is signed (a target behind the current point is negative), and
   * nothing is rounded: a current point partway through a level keeps its
   * exact remainder. Callers that want "XP remaining" clamp at 0 themselves.
   */
  function xpBetween(fromXp, target) {
    assertXp(fromXp, 'fromXp');
    return targetXp(target) - fromXp;
  }

  return { levelForXp, xpForLevel, xpBetween, MAX_LEVEL, MAX_XP };
});
