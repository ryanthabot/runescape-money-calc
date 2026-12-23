import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const pagesDir = path.join(__dirname, '..', 'pages');
const pageFiles = fs.readdirSync(pagesDir).filter((name) => name.endsWith('.js'));

// The chunked-list machine lives once, in frontend/src/useChunkedList.js:
// the query key and offset, the attempt a Retry bumps, the freshness guard
// over in-flight answers, the failed chunk's offset, and the derived
// chunkOut / chunkFailed / loadingMore the sentinel and the table read. These
// names are that machine's own; a page that defines them again has grown a
// second copy of the contract, and the next fix to it would have to be
// written twice.
const OWN_CHUNK_STATE = /\bconst\s+(?:chunkOut|chunkFailed|loadingMore)\s*=/;

describe('the chunked-list machine stays in the shared hook', () => {
  it('scans the pages', () => {
    expect(pageFiles.length).toBeGreaterThan(0);
  });

  for (const file of pageFiles) {
    it(`${file} derives no chunk state of its own`, () => {
      const source = fs.readFileSync(path.join(pagesDir, file), 'utf8');
      expect(OWN_CHUNK_STATE.test(source) ? file : null).toBeNull();
    });
  }
});
