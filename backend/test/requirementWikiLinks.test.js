const { useThrowawayDataDir } = require('./setup');
useThrowawayDataDir();

jest.mock('../src/services/weirdgloop', () => require('./weirdgloopMock'));
// The methods and guides routes price their figures on the live feed (issue #1513): answer it from the recorded fixture, never the network.
jest.mock('../src/services/livePrices', () => require('./livePricesMock'));
jest.mock('../src/services/wikiBucket', () => ({
  fetchAllRows: jest.fn().mockResolvedValue([]),
  buildQuery: jest.fn(),
  API_URL: 'https://example.invalid'
}));
jest.mock('../src/services/wiki', () => ({
  fetchGuideIndex: jest.fn(),
  fetchGuidePage: jest.fn(),
  MAX_CONCURRENT: 3,
  pageUrl: (title) =>
    'https://runescape.wiki/w/' +
    String(title || '')
      .split('/')
      .map((p) => encodeURIComponent(p))
      .join('/')
      .replace(/%3A/g, ':')
}));

const request = require('supertest');
const app = require('../src/index');
const wikiTitles = require('../src/services/wikiTitles');

// Creating a method schedules the debounced pending-titles pass; cancel it so
// no pass fires after Jest tears the environment down.
afterAll(() => wikiTitles.cancelPendingTitlesResolution());

describe('requirement wiki links (positive)', () => {
  it('attaches wiki from the cache on the three read endpoints', async () => {
    const { run: dbRun } = require('../src/models/database');
    dbRun(
      'INSERT INTO wiki_titles (input_title, title, page_id, missing, checked_at) VALUES (?, ?, ?, ?, ?)',
      ['Fishing', 'Fishing (skill)', 42, 0, new Date().toISOString()]
    );

    // Method list + detail
    const created = await request(app).post('/api/methods').send({
      name: 'Fishing method',
      requirements: [{ type: 'skill', label: 'Fishing 68' }]
    });
    expect(created.status).toBe(201);
    const id = created.body.method.id;

    const list = await request(app).get('/api/methods?search=Fishing method');
    expect(list.status).toBe(200);
    const listed = list.body.methods.find((m) => m.id === id);
    expect(listed.requirements[0].wiki).toEqual({
      title: 'Fishing (skill)',
      page_id: 42,
      url: 'https://runescape.wiki/w/Fishing%20(skill)'
    });

    const detail = await request(app).get(`/api/methods/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.method.requirements[0].wiki).toEqual({
      title: 'Fishing (skill)',
      page_id: 42,
      url: 'https://runescape.wiki/w/Fishing%20(skill)'
    });

    // Guide detail
    dbRun(
      "INSERT INTO guides (name, requirements, origin) VALUES (?, ?, 'wiki')",
      ['Guide', JSON.stringify([{ type: 'skill', label: 'Fishing 68' }])]
    );
    const guideRow = require('../src/models/database').getOne('SELECT id FROM guides WHERE name = ?', ['Guide']);
    const guide = await request(app).get(`/api/guides/${guideRow.id}`);
    expect(guide.status).toBe(200);
    expect(guide.body.requirements[0].wiki).toEqual({
      title: 'Fishing (skill)',
      page_id: 42,
      url: 'https://runescape.wiki/w/Fishing%20(skill)'
    });
  });
});