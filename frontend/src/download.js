// Hand a file to the browser: an object address and a click on an anchor
// that carries the `download` attribute, so the page never navigates and the
// browser saves (or asks where to save) under the name given. The address is
// released once the click has gone out.
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
