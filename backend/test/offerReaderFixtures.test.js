// The fixtures are generated, and the script that generates them is kept in
// the repository (backend/scripts/draw-offer-fixtures.js). This suite pins
// the pair together: running the script again produces the committed PNGs
// byte for byte, so the files in git always describe what the reader is
// tested against, and a changed layout or number must go through the script.
// It reads and writes only a scratch directory; the committed fixtures are
// never rewritten by a test.

const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'draw-offer-fixtures.js');
const COMMITTED = path.join(__dirname, 'fixtures', 'offer-reader');

jest.setTimeout(60000);

test('the fixture script regenerates the committed PNGs byte for byte', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rscalc-fixtures-'));
  try {
    await new Promise((resolve, reject) => {
      execFile(process.execPath, [SCRIPT, '--outDir', outDir], (error, stdout) => {
        if (error) reject(new Error(`draw-offer-fixtures.js failed: ${error.message}\n${stdout}`));
        else resolve(stdout);
      });
    });

    const generated = fs.readdirSync(outDir).sort();
    const committed = fs
      .readdirSync(COMMITTED)
      .filter((name) => name.endsWith('.png'))
      .sort();
    expect(committed.length).toBeGreaterThan(0);
    expect(generated).toEqual(committed);

    for (const name of committed) {
      const a = fs.readFileSync(path.join(COMMITTED, name));
      const b = fs.readFileSync(path.join(outDir, name));
      expect(a.length).toBe(b.length);
      expect(a.equals(b)).toBe(true);
    }
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});
