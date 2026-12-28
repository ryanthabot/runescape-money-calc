// parseProfitFromHtml reads the wiki's stated profit out of the rendered
// Mmgtable HTML (the figure the Guides list shows as "Wiki stated / hour
// (gp)" and sorts its default view by), so it must store a PER-HOUR figure
// and nothing else (issue #1443).
//
// The two shapes the wiki renders today (recorded live 2026-12-28 through
// the app's own fetchGuidePage):
// - {{Mmgtable}} (hourly): a "<th>Profit</th>" whose value cell is the
//   hourly figure, stated bare or "after tax" - the plain table is hourly
//   by the template's own definition.
// - {{Mmgtable recurring}}: the same-position header is "Profit per
//   instance" and its cell says so; the hourly rate is stated rows below
//   as "Effective profit" ... "per hour". The per-instance number is a
//   different quantity (an instance may take minutes or days): storing it
//   under an /hour column misfigures the guide by the instance rate
//   (issue #1443: -62,226,840 stored where the wiki states
//   -1,866,805,200/h). The app never scales or derives the wiki's figure,
//   so a page stating only a per-instance figure stores null.
//
// parseProfitFromHtml is not exported, so these tests drive it through
// fetchGuidePage, its real caller, over recorded table markup.
jest.mock('axios', () => {
  const get = jest.fn();
  return { __esModule: true, default: { get }, get };
});

function setup() {
  jest.clearAllMocks();
  let wiki;
  let axiosMock;
  jest.isolateModules(() => {
    axiosMock = require('axios').default;
    wiki = require('../src/services/wiki');
  });
  return { wiki, axiosMock };
}

function serveGuidePage(axiosMock, html, wikitext) {
  axiosMock.get.mockResolvedValue({
    data: { parse: { wikitext: wikitext || '{{Mmgtable|Activity=Test guide}}', text: html } }
  });
}

// The first tab of Money making guide/Operating optimised hide tanner,
// trimmed to the rows around the stated profit (structure and wording as
// the wiki renders them, U+2212 minus signs included).
function recurringHtml({ withEffectiveProfit = true, effectiveSaysPerHour = true } = {}) {
  return (
    '<table class="wikitable mmgtable"><tbody>' +
    '<tr><th colspan="2">Using the Optimised hide tanner to tan hides</th></tr>' +
    '<tr><th>Profit per instance</th>' +
    '<td class="image-container" rowspan="8"><span typeof="mw:File"><a href="/w/File:Optimised_hide_tanner.png" class="mw-file-description"><img src="/images/thumb/Optimised_hide_tanner.png/300px-Optimised_hide_tanner.png" width="300" height="169" /></a></span></td></tr>' +
    '<tr><td><span class="coins inventory-image coins-10000 coins-neg">\u221262,226,840</span> per instance, after tax</td></tr>' +
    '<tr><th>Activity time</th></tr>' +
    '<tr><td>2 minutes</td></tr>' +
    '<tr><th>Minimum recurrence time</th></tr>' +
    '<tr><td>8 days 23 hours</td></tr>' +
    (withEffectiveProfit ? '<tr><th>Effective profit</th></tr>' : '') +
    (withEffectiveProfit
      ? `<tr><td><span class="coins inventory-image coins-10000 coins-neg">\u22121,866,805,200</span>${effectiveSaysPerHour ? ' per hour' : ''}</td></tr>`
      : '') +
    '<tr><th>Skill requirements</th><th>Quest requirements</th></tr>' +
    '<tr><td>111 Invention</td><td>None</td></tr>' +
    '</tbody></table>'
  );
}

// The first tab of Money making guide/Mining iron ore (an hourly
// {{Mmgtable}}), trimmed the same way: the value cell carries no "per
// hour" wording - the bare figure after the "Profit" header IS the hourly
// figure on the plain template.
function hourlyHtml() {
  return (
    '<table class="wikitable mmgtable"><tbody>' +
    '<tr><th colspan="2">Requirements</th>' +
    '<td class="image-container" rowspan="11"><span typeof="mw:File"><a href="/w/File:Mining_iron_ore.png" class="mw-file-description"><img src="/images/thumb/Mining_iron_ore.png/400px-Mining_iron_ore.png" width="400" height="254" /></a></span></td></tr>' +
    '<tr><th colspan="2">Intensity</th></tr>' +
    '<tr><td colspan="2">High</td></tr>' +
    '<tr><th colspan="3">Results</th></tr>' +
    '<tr><th>Profit</th><th><a href="//en.wikipedia.org/wiki/Return_on_investment" class="extiw">ROI</a></th><th>Experience gained</th></tr>' +
    '<tr><td><span class="coins inventory-image coins-10000 coins-pos">1,003,863</span> after tax</td><td>13112%</td><td><div class="mmg-xpline">48,960 Mining</div></td></tr>' +
    '</tbody></table>'
  );
}

// A second tab on the same page with its own figures (distinct numbers, so
// a read past the first table is visible in the answer).
const SECOND_TAB_HTML =
  '<div class="tabbertab" data-title="Second hide">' +
  '<table class="wikitable mmgtable"><tbody>' +
  '<tr><th>Profit per instance</th>' +
  '<td class="image-container" rowspan="8"><span typeof="mw:File"><a href="/w/File:Second.png"><img src="/images/Second.png" /></a></span></td></tr>' +
  '<tr><td><span class="coins inventory-image coins-10000 coins-neg">\u22125,000,000</span> per instance, after tax</td></tr>' +
  '<tr><th>Effective profit</th></tr>' +
  '<tr><td><span class="coins inventory-image coins-10000 coins-neg">\u2212150,000,000</span> per hour</td></tr>' +
  '</tbody></table></div>';

describe('parseProfitFromHtml through fetchGuidePage', () => {
  test('a recurring table stores the stated Effective profit per hour', async () => {
    const { wiki, axiosMock } = setup();
    serveGuidePage(
      axiosMock,
      recurringHtml(),
      '{{Mmgtable recurring|Activity=Operating optimised hide tanner}}'
    );

    const page = await wiki.fetchGuidePage('Money making guide/Operating optimised hide tanner');

    // The wiki's own hourly figure, not the per-instance -62,226,840.
    expect(page.profitPerHourStated).toBe(-1866805200);
  });

  test('a recurring table stating only a per-instance figure stores null', async () => {
    const { wiki, axiosMock } = setup();
    serveGuidePage(
      axiosMock,
      // No "Effective profit" row; the "2 minutes" activity time below the
      // per-instance cell must not be read as a rate either.
      recurringHtml({ withEffectiveProfit: false }),
      '{{Mmgtable recurring|Activity=Operating optimised hide tanner}}'
    );

    const page = await wiki.fetchGuidePage('Money making guide/Operating optimised hide tanner');

    expect(page.profitPerHourStated).toBeNull();
  });

  test('an Effective profit cell that does not state per hour is not taken', async () => {
    const { wiki, axiosMock } = setup();
    serveGuidePage(
      axiosMock,
      recurringHtml({ effectiveSaysPerHour: false }),
      '{{Mmgtable recurring|Activity=Operating optimised hide tanner}}'
    );

    const page = await wiki.fetchGuidePage('Money making guide/Operating optimised hide tanner');

    // Not a stated per-hour figure, and the per-instance figure stays
    // unstored: null, never a derived or mislabelled number.
    expect(page.profitPerHourStated).toBeNull();
  });

  test('a plain hourly table keeps storing the Profit figure', async () => {
    const { wiki, axiosMock } = setup();
    serveGuidePage(axiosMock, hourlyHtml(), '{{Mmgtable|Activity=Mining iron ore}}');

    const page = await wiki.fetchGuidePage('Money making guide/Mining iron ore');

    expect(page.profitPerHourStated).toBe(1003863);
  });

  test('a table with no Profit header at all stores null', async () => {
    const { wiki, axiosMock } = setup();
    serveGuidePage(axiosMock, '<table><tbody><tr><td>nothing here</td></tr></tbody></table>');

    const page = await wiki.fetchGuidePage('Money making guide/Legacy page');

    expect(page.profitPerHourStated).toBeNull();
  });

  // Tabbed pages put several tables on one page while every other parsed
  // field (name, category, requirements, description) comes from the FIRST
  // Mmgtable. The figure must come from that same first table, so a later
  // tab's stated figure is never stored beside the first tab's name.
  test('a mixed page keeps the figure of the first hourly tab', async () => {
    const { wiki, axiosMock } = setup();
    serveGuidePage(
      axiosMock,
      hourlyHtml() + SECOND_TAB_HTML,
      '{{Mmgtable|Activity=Mining iron ore}}\n{{Mmgtable recurring|Activity=Second hide}}'
    );

    const page = await wiki.fetchGuidePage('Money making guide/Mixed tabs');

    // The first table's fields and the first table's figure - not the
    // later recurring tab's Effective profit (-150,000,000 per hour).
    expect(page.name).toBe('Mining iron ore');
    expect(page.profitPerHourStated).toBe(1003863);
  });

  test('a later stated figure is not stored for a first tab that states none', async () => {
    const { wiki, axiosMock } = setup();
    serveGuidePage(
      axiosMock,
      recurringHtml({ withEffectiveProfit: false }) + SECOND_TAB_HTML,
      '{{Mmgtable recurring|Activity=Operating optimised hide tanner}}\n{{Mmgtable recurring|Activity=Second hide}}'
    );

    const page = await wiki.fetchGuidePage('Money making guide/Mixed recurring tabs');

    // The first table states only a per-instance figure; the Effective
    // profit row found page-wide belongs to the second tab.
    expect(page.profitPerHourStated).toBeNull();
  });
});
