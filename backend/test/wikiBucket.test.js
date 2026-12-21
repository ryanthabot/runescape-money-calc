const { buildQuery } = require('../src/services/wikiBucket');

// buildQuery is pure: these pin the exact Lua string each option produces,
// including the quote escaping the Bucket API needs.
describe('bucket query building', () => {
  it('keeps the plain equality where and pagination', () => {
    const query = buildQuery('infobox_item', ['item_id', 'examine'], {
      where: { column: 'item_name', value: "O'Brien's axe" },
      limit: 500,
      offset: 100
    });
    expect(query).toBe(
      `bucket('infobox_item').select('item_id','examine')` +
        `.where('item_name','O\\'Brien\\'s axe').limit(500).offset(100).run()`
    );
  });

  it('excludes a page category with the wiki modules NOT condition', () => {
    const query = buildQuery('infobox_collection', ['page_name', 'name'], {
      whereNotCategory: 'Category:Recurring content'
    });
    expect(query).toContain(`.where(bucket.Not('Category:Recurring content'))`);
    expect(query.endsWith('.limit(500).offset(0).run()')).toBe(true);
  });

  it('matches any of several values on one column with an OR condition', () => {
    const query = buildQuery('recipe', ['page_name', 'production_json'], {
      whereAny: {
        column: 'production_main_output',
        values: ["'Hallowed Be the Everlight' painting", 'Zaros effigy']
      }
    });
    expect(query).toContain(
      `.where(bucket.Or(` +
        `{'production_main_output','\\'Hallowed Be the Everlight\\' painting'},` +
        `{'production_main_output','Zaros effigy'}))`
    );
  });

  // Issue #841: escaping only the quote assumes a backslash-escaped string
  // literal, so a backslash in the value must be escaped too. Otherwise a
  // value ending in `\` escapes the closing quote and the whole query breaks.
  it('escapes the backslash itself so a value ending in one cannot break the literal', () => {
    const query = buildQuery('recipe', null, {
      whereAny: { column: 'production_main_output', values: ['C:\\temp\\'] }
    });
    expect(query).toContain(`{'production_main_output','C:\\\\temp\\\\'}`);
  });

  it('escapes a backslash next to a quote', () => {
    const query = buildQuery('infobox_item', null, {
      where: { column: 'item_name', value: "a\\'b" }
    });
    expect(query).toContain(`.where('item_name','a\\\\\\'b')`);
  });

  it('adds no condition for an empty whereAny list', () => {
    const query = buildQuery('recipe', ['page_name'], { whereAny: { column: 'production_main_output', values: [] } });
    expect(query).toBe(`bucket('recipe').select('page_name').limit(500).offset(0).run()`);
  });
});
