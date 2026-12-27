// The e2e suite's build-ordering guard (issue #1257). The built-bundle spec
// (e2e/built-bundle-interop.spec.js) only guards the #951 class when EVERY
// entry path — the test:e2e script, a bare `npx playwright test`, CI — builds
// frontend/dist before the backend starts: the backend mounts the folder only
// when it exists at its startup, and a run that skips the build silently
// browses whatever bundle an earlier run (another branch, yesterday) left
// behind. The build therefore lives in the backend webServer's command, not
// in the npm script. Nothing here touches a database or the network.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
// Line endings differ between checkouts; normalise them before comparing.
const readText = (name) => fs.readFileSync(path.join(root, name), 'utf8').replace(/\r\n/g, '\n');
const configSource = readText('playwright.config.js');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

describe('e2e build ordering (#1257)', () => {
  it('builds frontend/dist in the backend webServer command, before e2e/server.js', () => {
    expect(configSource).toMatch(/command:\s*'node e2e\/build-frontend\.js && node e2e\/server\.js'/);
  });

  it('gives the backend webServer time to hold the build plus the boot', () => {
    const at = configSource.search(/command:\s*'node e2e\/build-frontend\.js && node e2e\/server\.js'/);
    expect(at).toBeGreaterThan(-1);
    // The entry's own timeout is the first one after its command; it must hold
    // the ~15-30s Vite build on top of the old boot-only 60s budget.
    const timeout = configSource.slice(at).match(/timeout:\s*([\d_]+)/);
    expect(timeout).not.toBeNull();
    expect(Number(timeout[1].replace(/_/g, ''))).toBeGreaterThanOrEqual(120_000);
  });

  it('does not build in the test:e2e script: the webServer owns the build', () => {
    const script = packageJson.scripts['test:e2e'];
    expect(script).toContain('e2e/ports.check.js');
    expect(script).toContain('playwright test');
    expect(script).not.toContain('build-frontend');
  });
});
