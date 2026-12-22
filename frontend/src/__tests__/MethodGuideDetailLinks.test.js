import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';

vi.mock('../api', async (importOriginal) => {
  const { mockApi } = await import('../test/apiMock');
  return mockApi(await importOriginal());
});

import Methods from '../pages/Methods';
import Guides from '../pages/Guides';

const WIKI_URL = 'https://runescape.wiki/w/Abyssal%20whip';
const REQ_URL = 'https://runescape.wiki/w/Fletching';

function expectCanonicalWikiLinks(container, allowed) {
  for (const anchor of container.querySelectorAll('a[href]')) {
    const href = anchor.getAttribute('href');
    if (!href.includes('runescape.wiki')) continue;
    expect(allowed, `unexpected wiki href ${href}`).toContain(href);
    expect(href.startsWith('https://runescape.wiki/w/')).toBe(true);
    expect(href).not.toMatch(/[ ()]/);
    expect(anchor).toHaveAttribute('target', '_blank');
    expect(anchor).toHaveAttribute('rel', 'noopener noreferrer');
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  api.getMethodsHarvestStatus.mockResolvedValue({ data: { status: 'idle' } });
  api.getGuidesSyncStatus.mockResolvedValue({ data: { status: 'idle' } });
});

describe('method and guide detail wiki links', () => {
  it('Methods io-table names link when wiki_url is present and stay text otherwise', async () => {
    const method = {
      id: 7,
      name: 'Steel bars',
      source: 'wiki-mmg',
      wiki_url: WIKI_URL,
      inputs: [
        { id: 440, name: 'Iron ore', quantity: 1, price: 545, total: 545, wiki_url: WIKI_URL },
        { id: 453, name: 'Coal', quantity: 2, price: 167, total: 334, wiki_url: null }
      ],
      outputs: [
        { id: 2353, name: 'Steel bar', quantity: 1, price: 1324, total: 1324, wiki_url: WIKI_URL }
      ],
      requirements: [
        { type: 'skill', label: 'Smithing 40', wiki: { title: 'Smithing', page_id: 1, url: REQ_URL } },
        { type: 'quest', label: 'Family Crest', wiki: null }
      ]
    };
    api.getMethods.mockResolvedValue({ data: { methods: [method], total: 1 } });
    const { container } = render(
      <MemoryRouter>
        <Methods />
      </MemoryRouter>
    );

    // The list is the shared table and the method's name is its wiki link
    // now (the link is the target, not the row), so the row's own button
    // opens the detail.
    await userEvent.click(await screen.findByRole('button', { name: 'Open this method' }));
    const detail = container.querySelector('.method-detail');
    expect(detail).not.toBeNull();

    const ironLink = within(detail).getByRole('link', { name: 'Iron ore' });
    expect(ironLink).toHaveAttribute('href', WIKI_URL);
    expect(ironLink).toHaveAttribute('target', '_blank');
    expect(ironLink).toHaveAttribute('rel', 'noopener noreferrer');
    expect(detail.querySelectorAll('a[href]')).toContain(ironLink);
    // Coal has no wiki_url -> no anchor in its cell
    const coalCell = Array.from(detail.querySelectorAll('td')).find((td) => td.textContent === 'Coal');
    expect(coalCell.querySelectorAll('a')).toHaveLength(0);

    // requirement chips
    const skillChip = Array.from(detail.querySelectorAll('.rs-requirements li')).find((c) => c.textContent.includes('Smithing 40'));
    expect(within(skillChip).getByRole('link', { name: 'Smithing 40' })).toHaveAttribute('href', REQ_URL);
    const questChip = Array.from(detail.querySelectorAll('.rs-requirements li')).find((c) => c.textContent.includes('Family Crest'));
    expect(questChip.querySelectorAll('a')).toHaveLength(0);

    expectCanonicalWikiLinks(detail, [WIKI_URL, REQ_URL]);
  });

  it('Guides requirements list links when wiki is present and stays text otherwise', async () => {
    const guide = {
      id: 3,
      name: 'Cleaning guam leaves',
      category: 'Herblore',
      members: false,
      profit_per_hour_stated: 1000,
      wiki_url: WIKI_URL,
      requirements: [
        { type: 'skill', label: 'Herblore 3', wiki: { title: 'Herblore', page_id: 2, url: REQ_URL } },
        { type: 'quest', label: 'No wiki', wiki: null }
      ]
    };
    api.getGuides.mockResolvedValue({ data: { guides: [guide], total: 1 } });
    api.getGuide.mockResolvedValue({ data: guide });
    const { container } = render(
      <MemoryRouter>
        <Guides />
      </MemoryRouter>
    );

    // The list is the shared table and the guide's name is its wiki link
    // now (the link is the target, not the row), so the row's own button
    // opens the detail.
    await userEvent.click(await screen.findByRole('button', { name: 'Open this guide' }));
    const detail = container.querySelector('.guide-detail');
    expect(detail).not.toBeNull();

    const linked = within(detail).getByRole('link', { name: 'Herblore 3' });
    expect(linked).toHaveAttribute('href', REQ_URL);
    const plain = Array.from(detail.querySelectorAll('.rs-requirements li')).find((li) => li.textContent.includes('No wiki'));
    expect(plain.querySelectorAll('a')).toHaveLength(0);

    expectCanonicalWikiLinks(detail, [WIKI_URL, REQ_URL]);
  });
});
