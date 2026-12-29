// The bridge between the app window and privileged code (a protected path:
// desktop/preload*.js). It exposes exactly one thing to the renderer —
// window.rsDesktop.captureOfferScreens — which invokes the one ipc channel
// the shell registers for it ('offer-reader:capture-screens', wired in
// desktop/main.js over desktop/offer-capture.js) and returns the answer.
// Opt-in by construction: nothing here captures anything by itself, and a
// capture exists only while the renderer asks for one. The contextIsolation
// wall stays up: the renderer gets the function, never ipcRenderer.
//
// The offer-reader page (a later pull request) crops one offer slot from
// these bytes and posts the crop itself to the local backend; the shell
// never talks to the network for this, and no byte is written to disk.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('rsDesktop', {
  captureOfferScreens: () => ipcRenderer.invoke('offer-reader:capture-screens')
});
