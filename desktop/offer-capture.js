// The offer reader's capture half (issue #1354): one opt-in, in-memory
// capture of the player's displays, handed to the renderer over the preload
// bridge (desktop/preload.js). The module imports nothing at all — not
// Electron, not a Node built-in — so it cannot touch the file system or the
// network: the wiring in desktop/main.js (a protected area) creates it with
// Electron's own desktopCapturer and screen, and it is unit-tested with
// fakes from the backend's Jest setup
// (backend/test/desktop-offer-capture.test.js). Nothing is captured at
// require time, on a timer or on any event: the capture runs only when
// captureScreens is called, once per call, and nothing is remembered
// between calls.
//
// THE CONTRACT (what the wiring in desktop/main.js uses)
//
//   const capture = createOfferCapture({ desktopCapturer, screen });
//
//   await capture.captureScreens();
//   // => { ok: true, screens: [{ id, name, width, height, png }, ...] }
//   //    or { ok: false, reason }
//
// - `captureScreens` takes no argument: nothing the renderer passes can
//   reach the operating system.
// - Only screens are requested (`desktopCapturer.getSources({ types:
//   ['screen'] })`), never another application's window.
// - The capture is requested at the largest display's native pixel size —
//   its DIP size (display.size) times its scaleFactor, so a 150 % UI scale
//   reads cleanly.
// - Each screen entry's `png` is the Uint8Array the source's thumbnail
//   reports (NativeImage.toPNG()), and `width`/`height` are the size the
//   capture actually came back at (NativeImage.getSize()).
// - Nothing this module does can throw, whatever its collaborators do:
//   every failure — no screens found, a rejected capture, an empty
//   thumbnail (a secure desktop such as a UAC prompt covers the screen), a
//   failing PNG encode — resolves `{ ok: false, reason }`, the reason a
//   short message that can never carry the captured bytes.

// An error's short message, or its String form.
function describe(error) {
  if (error && typeof error.message === 'string' && error.message) return error.message;
  return String(error);
}

// A display's native pixel size: its DIP size (Electron reports display.size
// in DIP units) times its scaleFactor, rounded. A missing or unusable
// scaleFactor reads as 1; a missing or unusable size reports 0, which
// largestNativeSize treats as no size.
function nativeSizeOf(display) {
  const width = display && Number(display.size && display.size.width);
  const height = display && Number(display.size && display.size.height);
  const rawFactor = display ? Number(display.scaleFactor) : NaN;
  const factor = Number.isFinite(rawFactor) && rawFactor > 0 ? rawFactor : 1;
  return {
    width: Number.isFinite(width) && width > 0 ? Math.round(width * factor) : 0,
    height: Number.isFinite(height) && height > 0 ? Math.round(height * factor) : 0
  };
}

// The largest native pixel size across the displays — max width and max
// height independently, so a portrait and a landscape display together give
// a box that fits both. Null when no display reports a usable size.
function largestNativeSize(displays) {
  let width = 0;
  let height = 0;
  for (const display of displays || []) {
    const size = nativeSizeOf(display);
    if (size.width > width) width = size.width;
    if (size.height > height) height = size.height;
  }
  return width > 0 && height > 0 ? { width, height } : null;
}

/**
 * The offer reader's capture: see THE CONTRACT at the top of this file.
 */
function createOfferCapture(options) {
  const opts = options || {};
  const desktopCapturer = opts.desktopCapturer;
  const screen = opts.screen;
  const usable =
    !!desktopCapturer &&
    typeof desktopCapturer.getSources === 'function' &&
    !!screen &&
    typeof screen.getAllDisplays === 'function';

  async function captureScreens() {
    if (!usable) {
      return { ok: false, reason: 'Screen capture is unavailable in this build' };
    }
    try {
      const displays = screen.getAllDisplays();
      const thumbnailSize = largestNativeSize(displays);
      if (!thumbnailSize) {
        return { ok: false, reason: 'Screen capture failed: no display reported a usable size' };
      }
      // Screens only, never another application's window; and the options
      // are built here from the displays alone — nothing the renderer said
      // reaches the operating system.
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize });
      if (!Array.isArray(sources) || sources.length === 0) {
        return { ok: false, reason: 'Screen capture found no screens' };
      }
      const screens = [];
      for (const source of sources) {
        const label = (source && (source.name || source.id)) || 'a screen';
        const thumbnail = source && source.thumbnail;
        const size = thumbnail && typeof thumbnail.getSize === 'function' ? thumbnail.getSize() : null;
        const width = size && Number(size.width);
        const height = size && Number(size.height);
        if (!thumbnail || !width || !height) {
          // Windows hands back an empty thumbnail while a secure desktop (a
          // UAC prompt, say) covers the screen. That is a capture that
          // failed, and it is named as one: a partial answer risks the page
          // reading half a capture as a whole one.
          return { ok: false, reason: `The capture of ${label} came back empty` };
        }
        try {
          const png = thumbnail.toPNG();
          screens.push({ id: source.id, name: source.name, width, height, png });
        } catch (err) {
          return { ok: false, reason: `The capture of ${label} failed: ${describe(err)}` };
        }
      }
      return { ok: true, screens };
    } catch (err) {
      return { ok: false, reason: `Screen capture failed: ${describe(err)}` };
    }
  }

  return { captureScreens };
}

module.exports = { createOfferCapture, largestNativeSize };
