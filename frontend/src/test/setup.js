// Vitest setup: jest-dom matchers (toBeInTheDocument, toBeDisabled, …).
// `globals: true` in vite.config.js also lets Testing Library register its
// automatic cleanup after each test.
import '@testing-library/jest-dom/vitest';
import MethodCodec from '../../../shared/methodCodec.js';
import WikiUrl from '../../../shared/wikiUrl.js';

// In the browser the UMD codec registers itself on `self`; under Vite's
// module transform it resolves as the default export instead. Put it back on
// the global so pages that read `self.MethodCodec` behave as they do in the app.
if (typeof self !== 'undefined' && !self.MethodCodec) {
  self.MethodCodec = MethodCodec;
}
if (typeof self !== 'undefined' && !self.WikiUrl) {
  self.WikiUrl = WikiUrl;
}
