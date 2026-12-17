import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Pages/entries keep the CRA-era .js extension, so route them through
// esbuild's jsx loader for dev-time scanning and the production build.
export default defineConfig({
  plugins: [react()],
  esbuild: {
    loader: 'jsx',
    include: /src\/.*\.jsx?$/,
    exclude: [],
  },
  optimizeDeps: {
    esbuildOptions: {
      loader: {
        '.js': 'jsx',
      },
    },
  },
  server: {
    host: '127.0.0.1',
    // Allow importing the isomorphic share codec from ../shared (outside the
    // frontend package root) in dev; rollup handles it at build time anyway.
    fs: {
      allow: ['..'],
    },
  },
  // Component tests run in jsdom through the same esbuild JSX loader above.
  // `vitest run` (the `test` script) does one pass and fails on any failure.
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './src/test/setup.js',
  },
});
