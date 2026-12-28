// Offer reader (Vision Goal 9): the OCR engine wrapper - the module's one
// impure piece. It owns the tesseract worker, whose language model ships
// inside the app: the trained data resolves to this install's own
// node_modules (@tesseract.js-data/eng), never a URL, so a read makes no
// network request and writes no cache file (cacheMethod 'none'). The worker
// is created lazily on first use, kept warm for the process, and recognition
// itself touches no file, clock or socket - which is what the purity test
// proves with those surfaces stubbed to throw.
//
// The worker runs recognition in its own thread with the model in wasm
// memory, and it is deterministic: the same crop reads the same words on
// every call (pinned by the fixture tests, which read each fixture twice).

const path = require('path');

let workerPromise = null;

// The bundled language model: the tessdata "best int" LSTM for English,
// 2.9 MB gzipped, quantised from the best-quality model - the probes read the
// fixtures identically to the 10.9 MB standard model, so the smaller one
// ships. require.resolve keeps the path inside node_modules of this install.
function languageDataPath() {
  return path.dirname(
    require.resolve('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz')
  );
}

async function getWorker() {
  if (workerPromise === null) {
    workerPromise = (async () => {
      const { createWorker } = require('tesseract.js');
      const worker = await createWorker('eng', 1, {
        langPath: languageDataPath(),
        gzip: true,
        cacheMethod: 'none'
      });
      // One pass over the whole crop: the game's offer panel is a block of
      // short rows, and tesseract's own layout analysis places every word,
      // so the pure core can anchor on the words' boxes at any UI scale.
      await worker.setParameters({ tessedit_pageseg_mode: '6' });
      return worker;
    })();
    // A failed start (no data package, wasm unavailable) must not poison the
    // memo: the next read tries again.
    workerPromise.catch(() => {
      workerPromise = null;
    });
  }
  return workerPromise;
}

// One crop in, the words out: text, confidence (tesseract's 0-100) and
// bounding box each, in reading order. The buffer is decoded by the engine
// in memory and dropped when the answer returns; nothing is written.
async function scanImage(imageBuffer) {
  const worker = await getWorker();
  const { data } = await worker.recognize(imageBuffer, {}, { text: true, blocks: true });
  const words = [];
  for (const block of data.blocks || []) {
    for (const paragraph of block.paragraphs || []) {
      for (const line of paragraph.lines || []) {
        for (const word of line.words || []) {
          words.push({
            text: word.text,
            confidence: word.confidence,
            box: {
              x0: word.bbox.x0,
              y0: word.bbox.y0,
              x1: word.bbox.x1,
              y1: word.bbox.y1
            }
          });
        }
      }
    }
  }
  words.sort((a, b) => (a.box.y0 - b.box.y0) || (a.box.x0 - b.box.x0));
  return { words };
}

// Load the worker without reading anything - the purity test calls this
// before it stubs the world to throw.
async function warm() {
  await getWorker();
}

// Give the worker back (tests call this in their teardown).
async function terminate() {
  if (workerPromise === null) return;
  const pending = workerPromise;
  workerPromise = null;
  try {
    const worker = await pending;
    await worker.terminate();
  } catch {
    // A worker that never started has nothing to terminate.
  }
}

module.exports = { scanImage, warm, terminate, languageDataPath };