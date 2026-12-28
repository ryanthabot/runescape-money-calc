// Offer reader (Vision Goal 9): the OCR engine wrapper - the module's one
// impure piece. It owns the tesseract worker, whose language model ships
// inside the app: the trained data resolves to this install's own
// node_modules (@tesseract.js-data/eng), never a URL, so a read makes no
// network request and writes no cache file (cacheMethod 'none'). That is
// pinned by the bundling test on workerOptions(), not by the offline guard:
// the guard's stubs bind the test process only, and the worker runs in its
// own thread, where a dropped or remote langPath would silently fall back to
// tesseract.js's CDN without anything in this process ever seeing it.
//
// The worker is created lazily on first use and kept warm for the process.
// Recognition runs in that worker thread with the model in wasm memory, and
// it is deterministic: the same crop reads the same words on every call
// (pinned by the fixture tests, which read each fixture twice). The thread
// is also outside the purity test's reach: the test proves the main thread's
// own part of a read - the buffer checks and the word-list assembly - with
// fs, net, fetch, the clock and Electron stubbed to throw in the test
// process. The recognition itself calls performance.now() inside the worker
// thread, where those stubs cannot see it.

const path = require('path');

let workerPromise = null;
// Every worker promise this process created, until terminate() puts the
// worker down - including workers a read error poisoned (the memo forgets
// them, but their thread is still alive and teardown must still reach it).
const liveWorkers = new Set();
// Per-worker bookkeeping: how many scans are in flight on it, and whether an
// error has poisoned it (a poisoned worker is never handed out again).
const workerStates = new WeakMap();

// The bundled language model: the tessdata "best int" LSTM for English,
// 2.9 MB gzipped, quantised from the best-quality model - the probes read the
// fixtures identically to the 10.9 MB standard model, so the smaller one
// ships. require.resolve keeps the path inside node_modules of this install.
function languageDataPath() {
  return path.dirname(
    require.resolve('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz')
  );
}

// The options the engine builds for every worker (the bundling test asserts
// them, because the offline guard cannot see the worker thread where a CDN
// fallback would happen): the model path resolves inside this install's own
// node_modules - dropped or replaced with a URL, tesseract.js would silently
// load the model from its CDN instead - and no cache file is ever written.
function workerOptions() {
  return {
    langPath: languageDataPath(),
    gzip: true,
    cacheMethod: 'none'
  };
}

function workerState(worker) {
  let state = workerStates.get(worker);
  if (state === undefined) {
    state = { jobs: 0, poisoned: false };
    workerStates.set(worker, state);
  }
  return state;
}

function retire(worker) {
  worker.terminate().catch(() => {
    // A worker that already stopped has nothing to terminate.
  });
}

// The worker's error callback (createWorker's errorHandler option). Without
// it, tesseract.js handles a rejected job by throwing inside its own message
// handler - an uncaught exception that exits the process (code 1) before the
// awaiting catch can run; a failed engine start crashes the same way. Here a
// worker error instead poisons the worker and drops the memo, so the read in
// flight fails through recognize's own rejection - which readOffer turns
// into { ok: false, reason } - and the next read starts a fresh worker. The
// poisoned worker itself is put down only once no scan is still running on
// it: another read may legitimately be waiting on its last healthy job.
function handleWorkerError() {
  const pending = workerPromise;
  workerPromise = null;
  if (!pending) return;
  pending
    .then((worker) => {
      const state = workerState(worker);
      state.poisoned = true;
      if (state.jobs === 0) retire(worker);
    })
    .catch(() => {
      // A worker that never started has nothing to retire.
    });
}

async function getWorker() {
  if (workerPromise === null) {
    workerPromise = (async () => {
      const { createWorker } = require('tesseract.js');
      const worker = await createWorker('eng', 1, {
        ...workerOptions(),
        errorHandler: handleWorkerError
      });
      // One pass over the whole crop: the game's offer panel is a block of
      // short rows, and tesseract's own layout analysis places every word,
      // so the pure core can anchor on the words' boxes at any UI scale.
      await worker.setParameters({ tessedit_pageseg_mode: '6' });
      return worker;
    })();
    liveWorkers.add(workerPromise);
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
// in memory and dropped when the answer returns; nothing is written. A job
// the worker could not run - a crop its own decoder refuses, a start that
// went wrong mid-read - rejects here, and readOffer catches it into
// { ok: false, reason }. A worker thread that dies mid-read is another
// matter: tesseract.js v7 neither resolves nor rejects the recognize
// promise of a dead thread, so such a read stays pending in this await and
// nothing here times it out.
async function scanImage(imageBuffer) {
  const worker = await getWorker();
  const state = workerState(worker);
  state.jobs += 1;
  let data;
  try {
    ({ data } = await worker.recognize(imageBuffer, {}, { text: true, blocks: true }));
  } catch (error) {
    // The worker rejected the job: tesseract's worker script rejects with
    // err.toString() (a string), or the start itself rejected with an Error.
    // Surface the detail - readOffer turns it into { ok: false, reason }.
    throw new Error(
      typeof error === 'string' ? error : (error && error.message) || 'the worker rejected the read'
    );
  } finally {
    state.jobs -= 1;
    if (state.poisoned && state.jobs === 0) retire(worker);
  }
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

// Put every worker this process created back down (tests call this in their
// teardown), whether or not a read error poisoned it along the way.
async function terminate() {
  const pending = [...liveWorkers];
  liveWorkers.clear();
  workerPromise = null;
  for (const promise of pending) {
    try {
      const worker = await promise;
      await worker.terminate();
    } catch {
      // A worker that never started has nothing to terminate.
    }
  }
}

module.exports = { scanImage, warm, terminate, languageDataPath, workerOptions };
