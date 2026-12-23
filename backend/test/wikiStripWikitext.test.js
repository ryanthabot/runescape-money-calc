// stripWikitext is the plain-text step of a guide sync. It is not exported,
// so these tests drive it through fetchGuidePage, its real caller.
//
// Issue #839: the template stripper used to remove only the innermost level
// per pass and loop until nothing changed, so N nested {{ took N passes over
// an O(N) string: quadratic. One deeply nested wiki page stalled the whole
// guide sync.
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

function serveParsedPage(axiosMock, wikitext) {
  axiosMock.get.mockResolvedValue({
    data: { parse: { wikitext, text: '' } }
  });
}

// {{t|{{t|...x...}}}} at the given depth.
function nestedTemplate(depth) {
  let inner = 'x';
  for (let i = 0; i < depth; i++) inner = `{{t|${inner}}}`;
  return inner;
}

describe('stripWikitext', () => {
  test('ordinary wikitext keeps its plain text', async () => {
    const { wiki, axiosMock } = setup();
    serveParsedPage(
      axiosMock,
      '{{Mmgtable|Activity=[[Mining]] iron ore|Details=' +
        'Mine [[Iron ore]] at the [[Mining site|mine]] {{Cleanup}} ' +
        '<ref name="x">source</ref> for {{Coins|500}} profit}}'
    );

    const page = await wiki.fetchGuidePage('Money making guide/Test');

    expect(page.name).toBe('Mining iron ore');
    expect(page.description).toBe('Mine Iron ore at the mine for profit');
  });

  test('nested templates are removed outermost with their content', async () => {
    const { wiki, axiosMock } = setup();
    serveParsedPage(
      axiosMock,
      '{{Mmgtable|Activity=Test|Details=A {{outer|{{inner|{{deepest|v}}}}}} B}}'
    );

    const page = await wiki.fetchGuidePage('Money making guide/Test');

    expect(page.description).toBe('A B');
  });

  // The regression test for issue #839: a linear stripper answers a deeply
  // nested page in milliseconds, the old one level per pass loop took
  // seconds. Kept as a wall-clock pin deliberately (issue #974's audit): the
  // window measures in-process work only - the strip, the suite's own mocked
  // instantaneous axios answer, a fresh slot limiter - so nothing but the
  // scheduler can stretch it. Readings across the machines it has been
  // measured on: ~0.5 ms idle, ~6-12 ms on a loaded laptop, so the 1000 ms
  // bound sits ~85-2000x above them, far past the 6-11x load inflation the
  // #927 verification measured, while the pre-#839 loop misses it by ~6x
  // (measured 5.8 s).
  async function timeStrip(wiki, axiosMock, details) {
    serveParsedPage(axiosMock, `{{Mmgtable|Activity=Test|Details=${details}}}`);
    const start = process.hrtime.bigint();
    await wiki.fetchGuidePage('Money making guide/Test');
    return Number(process.hrtime.bigint() - start) / 1e6;
  }

  test('deeply nested templates are stripped in linear time', async () => {
    const { wiki, axiosMock } = setup();
    expect(await timeStrip(wiki, axiosMock, nestedTemplate(20000))).toBeLessThan(1000);
  }, 30000);

  test('a long run of braces around text is stripped in linear time', async () => {
    const { wiki, axiosMock } = setup();
    const braces = '{{'.repeat(20000) + 'x' + '}}'.repeat(20000);
    expect(await timeStrip(wiki, axiosMock, braces)).toBeLessThan(1000);
  }, 30000);

  // The regression tests for issue #967: stripWikitext's comment, ref and
  // link passes each rescanned the whole remainder per unclosed `<!--`,
  // `<ref` or `[[` start, so one field holding many opens and no closer cost
  // O(starts x length) inside the guide sync, the way #839 stalled it with
  // nested templates. The bound is loose (about 100x the linear time) so a
  // slow CI machine cannot fail it; the per-start rescan is far over it.
  test('a long run of unclosed comments is stripped in linear time', async () => {
    const { wiki, axiosMock } = setup();
    expect(await timeStrip(wiki, axiosMock, '<!--'.repeat(80000))).toBeLessThan(1000);
  }, 30000);

  test('a long run of unclosed refs is stripped in linear time', async () => {
    const { wiki, axiosMock } = setup();
    expect(await timeStrip(wiki, axiosMock, '<ref>a>'.repeat(120000))).toBeLessThan(1000);
  }, 30000);

  test('a long run of unclosed links is stripped in linear time', async () => {
    const { wiki, axiosMock } = setup();
    expect(await timeStrip(wiki, axiosMock, '[[x'.repeat(50000))).toBeLessThan(1000);
  }, 30000);

  // The regression tests for issue #1015: the external-link and html-tag
  // regexes still rescanned the whole remainder per unclosed start, so one
  // field holding many `[http://` or `<tag ` opens and no closer cost
  // O(starts x length) inside the guide sync, like the #967 passes before.
  test('a long run of unclosed external links is stripped in linear time', async () => {
    const { wiki, axiosMock } = setup();
    expect(await timeStrip(wiki, axiosMock, '[http://a '.repeat(40000))).toBeLessThan(1000);
  }, 30000);

  test('a long run of unclosed tags is stripped in linear time', async () => {
    const { wiki, axiosMock } = setup();
    expect(await timeStrip(wiki, axiosMock, '<tag '.repeat(40000))).toBeLessThan(1000);
  }, 30000);
});
