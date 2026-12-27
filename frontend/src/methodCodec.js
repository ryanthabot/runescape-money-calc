import MethodCodecDefault from '../../shared/methodCodec.js';

// The frontend's one read of the shared share codec (shared/methodCodec.js).
// The codec is a UMD module: where the build serves it through the CommonJS
// interop (the production bundle wraps the app in a CJS module, and Vitest
// wraps it the same way) the default import is the codec object; where the dev
// server evaluates it as plain ESM there is no default export and the module
// registers itself on `self` instead. Exactly one of the two paths holds the
// object in every environment, so no build can drop it — a page that imports
// this seam never depends on a global having been set first.
const MethodCodec =
  MethodCodecDefault || (typeof self !== 'undefined' ? self.MethodCodec : undefined);

export default MethodCodec;
