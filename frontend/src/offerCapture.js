// The offer reader's browser-image seam (issue #1355): the only code in the
// flow that touches a Blob's bytes, an ImageBitmap or a canvas. Component
// tests mock this module — jsdom has neither canvas nor createImageBitmap —
// and the Playwright spec exercises it for real in Chromium.
//
// Privacy shape (the vision's Goal 9): every function here works on what its
// caller already holds in memory. Nothing writes a file, nothing fetches,
// and the only Blob that leaves the dialog is the crop the player confirms.

// One capture's raw bytes, however the desktop bridge handed them over, as a
// PNG Blob. The payload type is the bridge's own decision (issue #1354), so
// the page normalises every shape it could choose: a typed array, an
// ArrayBuffer, or a base64 string.
export function bridgePngToBlob(png) {
  let bytes;
  if (typeof png === 'string') {
    const binary = atob(png);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  } else if (ArrayBuffer.isView(png)) {
    bytes = new Uint8Array(png.buffer, png.byteOffset, png.byteLength);
  } else if (png instanceof ArrayBuffer) {
    bytes = new Uint8Array(png);
  } else {
    throw new TypeError('the screenshot arrived in no shape the app reads');
  }
  return new Blob([bytes], { type: 'image/png' });
}

// Decode a PNG Blob into a bitmap the crop draws from. The caller closes it
// when the dialog closes, so the decoded pixels are released with the rest.
export async function decodeImage(blob) {
  return createImageBitmap(blob);
}

// Cut one native-pixel rect out of a decoded capture as a PNG Blob. The crop
// is taken at the capture's own resolution — never the preview's size — so
// the OCR reads clean pixels however the preview is scaled to fit.
export async function cropToPng(source, rect) {
  const canvas = document.createElement('canvas');
  canvas.width = rect.width;
  canvas.height = rect.height;
  const context = canvas.getContext('2d');
  context.drawImage(source, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('the crop could not be encoded as a PNG'));
    }, 'image/png');
  });
}
