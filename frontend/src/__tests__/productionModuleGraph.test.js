import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { LayoutProvider } from '../context/LayoutContext';
import MethodCodec from '../../../shared/methodCodec.js';

// The wiki guard (shared/wikiUrl.js) and the share codec (shared/methodCodec.js)
// are UMD modules the frontend reads through frontend/src/isWikiPage.js and
// frontend/src/methodCodec.js. This suite pins the world the production bundle
// actually runs in: nothing plants self.WikiUrl or self.MethodCodec by hand.
// Before the plain-import fix, the production build wrapped the app in a
// CommonJS interop module in which both UMD files took their `module.exports`
// branch, so the browser globals were never published and every WikiLink and
// share import in the shipped app was dead. Component tests cannot see that:
// frontend/src/test/setup.js plants both globals before every suite, so these
// tests delete them before the first import of the modules under test, the
// state a production bundle starts from.
//
// The pages themselves (ShareImport here) are imported dynamically, after the
// deletion, because their module bodies capture the guard/codec at evaluation
// time — re-importing re-runs that capture, as a fresh bundle load does.

const PASTE_PLACEHOLDER = 'http://.../share#RS3M1... or RS3M1...';

describe('the module graph the production bundle uses', () => {
  it('resolves a valid wiki address without a hand-planted WikiUrl global', async () => {
    delete self.WikiUrl;
    const { isWikiPageUrl } = await import('../isWikiPage');

    expect(isWikiPageUrl('https://runescape.wiki/w/Abyssal_whip')).toBe(true);
    expect(isWikiPageUrl('https://www.runescape.wiki/w/Abyssal_whip')).toBe(true);
    // The guard still keeps everything that is not a wiki page address out.
    expect(isWikiPageUrl('https://example.com/Abyssal_whip')).toBe(false);
    expect(isWikiPageUrl('javascript:alert(1)')).toBe(false);
    expect(isWikiPageUrl('')).toBe(false);
  });

  it('imports a pasted share code without a hand-planted MethodCodec global', async () => {
    delete self.MethodCodec;
    const { default: ShareImport } = await import('../pages/ShareImport');

    const code = MethodCodec.encodeMethod({
      name: 'Shared prayer mixing',
      skill: 'Herblore',
      members: true,
      inputs: [{ id: 231, n: 'Snapdragon', q: 1 }],
      outputs: [{ id: 139, n: 'Prayer potion (3)', q: 1 }]
    });

    render(
      <MemoryRouter>
        <LayoutProvider>
          <ShareImport />
        </LayoutProvider>
      </MemoryRouter>
    );
    const field = screen.getByPlaceholderText(PASTE_PLACEHOLDER);
    await userEvent.click(field);
    await userEvent.paste(code);
    await userEvent.click(screen.getByRole('button', { name: 'Import' }));

    // The decode is the whole point of the page: the shared method shows and
    // the save action appears. Without a working codec the paste is swallowed
    // and the page stays on the empty import form.
    expect(await screen.findByRole('button', { name: 'Save to My Methods' })).toBeInTheDocument();
    expect(screen.getByDisplayValue('Shared prayer mixing')).toBeInTheDocument();
  });
});
