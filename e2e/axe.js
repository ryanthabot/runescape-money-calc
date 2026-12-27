'use strict';

const { expect } = require('@playwright/test');

// The three helpers the specs kept re-declaring per file (issue #1191): the
// pre-navigation preference writer, the animation settle and the axe scan.
// One definition lives here; a spec's variant — the whole document or one
// region, every violation or only the blocking ones — is a parameter, never
// a new copy.
//
// This module is loaded by Node, so it declares no browser globals (the lint
// gate keeps every e2e helper free of them, #1026). The callbacks below run
// inside the page, where those globals exist: each names them through
// globalThis — in a browser page that object is window — shadowed locally
// under their page names, so the shipped code reads as the page reads it.

const AXE_PATH = require.resolve('axe-core/axe.min.js');

// A preference (the theme, the layout) set before the page's scripts run, so
// the first paint already carries it — the layout is read once, at mount.
// addInitScript fires on every navigation AND reload, so it re-applies the
// value then too: never also pin here a preference a test persists through
// page.evaluate, or the init script would silently reset it on the next
// reload — both theme screenshots read light until that was understood
// (#944). One call per key.
function setPreference(page, key, value) {
  return page.addInitScript(
    ({ key: preferenceKey, value: preferenceValue }) => {
      const window = globalThis; // the page's window
      window.localStorage.setItem(preferenceKey, preferenceValue);
    },
    { key, value }
  );
}

// Axe reads computed styles: a scan landing mid-animation reads every colour
// blended with the background. Routes mount with a short opacity rise
// (Dashboard.css `page-rise`) and the footer's status chip shimmers while it
// loads, so await every animation's finish before scanning. Under
// `reducedMotion: 'reduce'` (the specs set it) each animation collapses to a
// single 0.01ms pass and this resolves at once. Where a page keeps an
// animation running forever without reduced motion — the skeleton's pulse on
// the showcase pages — pass `{ finiteOnly: true }` to await only the finite
// ones.
function settle(page, { finiteOnly = false } = {}) {
  return page.evaluate((finite) => {
    const document = globalThis.document; // the page's document
    const animations = finite
      ? document.getAnimations().filter(
          (animation) => animation.effect?.getTiming?.().iterations !== Infinity
        )
      : document.getAnimations();
    return Promise.all(animations.map((animation) => animation.finished.catch(() => {})));
  }, finiteOnly);
}

// Runs axe over one region — a selector, or the element at `index` when
// several match — or over the whole document (no selector), and returns the
// violations as plain serialisable objects. Injects axe-core itself, so a
// scan is self-contained. The specs' two variants stay parameters:
//
//   threshold: 'serious' (default) keeps only serious and critical
//     violations — and, unless `assert: false`, expects the list empty
//     itself, failing with the violations serialised (the shape most specs
//     scan with, whose call sites read `await scan(page, '.page')`).
//   threshold: 'all' returns every violation, for the specs that filter with
//     their own blockingViolations and assert on that.
//
//   assert: false hands the (threshold-filtered) list back without asserting
//     — the specs whose own expect carries the context in its message (the
//     theme, the layout), and those that scan a state too volatile to judge
//     here.
//
//   shape: 'flat' (default) — { id, impact, help, targets, summaries }.
//   shape: 'nodes' — { id, impact, help, nodes: [{ target, summary }] }, the
//     document-level scans' shape; `checks: true` adds each node's axe check
//     data (the measured colours of a contrast failure) to every node.
async function scan(
  page,
  selector,
  { threshold = 'serious', shape = 'flat', checks = false, index = 0, assert = threshold === 'serious' } = {}
) {
  await page.addScriptTag({ path: AXE_PATH });
  const violations = await page.evaluate(
    async ({ rootSelector, rootIndex, keepAll, asNodes, withChecks }) => {
      const window = globalThis; // the page's window
      const document = window.document;
      const root = rootSelector ? document.querySelectorAll(rootSelector)[rootIndex] : document;
      const results = await window.axe.run(root);
      return results.violations
        .filter((violation) => keepAll || violation.impact === 'serious' || violation.impact === 'critical')
        .map((violation) => {
          const head = { id: violation.id, impact: violation.impact, help: violation.help };
          if (!asNodes) {
            return {
              ...head,
              targets: violation.nodes.map((node) => node.target),
              summaries: violation.nodes.map((node) => node.failureSummary)
            };
          }
          return {
            ...head,
            nodes: violation.nodes.map((node) => {
              const item = { target: node.target, summary: node.failureSummary };
              if (withChecks) item.checks = node.any.map((check) => check.data).filter(Boolean);
              return item;
            })
          };
        });
    },
    {
      rootSelector: selector,
      rootIndex: index,
      keepAll: threshold === 'all',
      asNodes: shape === 'nodes',
      withChecks: checks
    }
  );
  if (assert) {
    expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
  }
  return violations;
}

module.exports = { setPreference, settle, scan };
