// Release and packaging guards (issues #159 and #164). The attribution and
// disclaimer wording is the owner's decision: ATTRIBUTION.md may repeat what
// the README's "Attribution & disclaimer" section says and add only the
// unsigned-builds line, and the electron-builder configuration must ship the
// file. build:desktop must keep the native-module check before packaging and
// the packaged smoke test after it. Nothing here touches a database or the app.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
// Line endings differ between checkouts; normalise them before comparing.
const readText = (name) => fs.readFileSync(path.join(root, name), 'utf8').replace(/\r\n/g, '\n');
const readme = readText('README.md');
const attribution = readText('ATTRIBUTION.md');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const collapse = (text) => text.replace(/\s+/g, ' ').trim();

// The text of a "## name" section of the README, up to the next "## " heading.
function readmeSection(name) {
  const start = readme.indexOf(`## ${name}\n`);
  if (start === -1) return '';
  const rest = readme.slice(start + `## ${name}`.length);
  const end = rest.search(/\n## /);
  return rest.slice(0, end === -1 ? rest.length : end);
}

// Paragraphs with their line breaks collapsed, headings left out.
function paragraphs(text) {
  return text
    .split(/\n\s*\n/)
    .map(collapse)
    .filter((paragraph) => paragraph !== '' && !paragraph.startsWith('#'));
}

const isUnsignedBuildsLine = (paragraph) => /^Builds are unsigned until the owner provides a certificate\b/.test(paragraph);

describe('ATTRIBUTION.md', () => {
  const paragraphsOfPage = paragraphs(attribution);
  // The README section's wording, without the line that points at this file.
  const readmeWording = paragraphs(readmeSection('Attribution & disclaimer')).filter(
    (paragraph) => !paragraph.includes('ATTRIBUTION.md')
  );

  it('is a titled page with wording to check', () => {
    expect(attribution.trim().split('\n')[0]).toBe('# Attribution & disclaimer');
    expect(paragraphsOfPage.length).toBeGreaterThan(1);
  });

  it('adds exactly one line about unsigned builds', () => {
    expect(paragraphsOfPage.filter(isUnsignedBuildsLine)).toHaveLength(1);
  });

  it('says nothing beyond the README section and the unsigned-builds line', () => {
    const unexplained = paragraphsOfPage.filter(
      (paragraph) => !isUnsignedBuildsLine(paragraph) && !readmeWording.includes(paragraph)
    );
    expect(unexplained).toEqual([]);
  });

  it('repeats the README wording word for word, so nothing is lost beside the executable', () => {
    expect(readmeWording.length).toBeGreaterThanOrEqual(2);
    expect(paragraphsOfPage).toEqual(expect.arrayContaining(readmeWording));
  });
});

describe('electron-builder configuration', () => {
  it('ships ATTRIBUTION.md beside the executable', () => {
    expect(packageJson.build.extraFiles).toContain('ATTRIBUTION.md');
  });

  it('publishes to the repository\'s GitHub Releases', () => {
    expect(packageJson.build.publish).toEqual({
      provider: 'github',
      owner: 'ryanthabot',
      repo: 'runescape-money-calc'
    });
  });

  it('is a beta line, with the lockfile carrying the same version', () => {
    const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
    expect(packageJson.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(lock.version).toBe(packageJson.version);
    expect(lock.packages[''].version).toBe(packageJson.version);
  });
});

describe('build:desktop', () => {
  const steps = packageJson.scripts['build:desktop'].split(/\s*&&\s*/);

  it('checks the backend\'s native module under Electron before packaging, then starts the packaged app', () => {
    expect(steps).toEqual([
      'npm run build:frontend',
      'npm run build:backend',
      'npm run rebuild:native',
      'electron-builder --win --publish never',
      'npm run smoke:packaged'
    ]);
    expect(packageJson.scripts['rebuild:native']).toBe('node scripts/rebuild-native.js');
    expect(packageJson.scripts['smoke:packaged']).toBe('node scripts/smoke-packaged.js');
  });

  it('only builds: with a publish block configured, an unflagged electron-builder uploads on a tag or a CI machine', () => {
    expect(steps[3]).toMatch(/--publish never$/);
  });
});
