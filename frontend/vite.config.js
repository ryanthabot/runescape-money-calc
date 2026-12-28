import { availableParallelism } from 'node:os';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Pages/entries keep the CRA-era .js extension, so route them through
// esbuild's jsx loader for dev-time scanning and the production build.
//
// The frontend reads two isomorphic UMD modules from ../shared (wikiUrl.js,
// methodCodec.js) through its own seams (isWikiPage.js, methodCodec.js). The
// UMD pattern sets module.exports under a CJS wrapper and publishes a browser
// global when it evaluates as ESM, and Rollup parses the files as ESM — so a
// plain default import needs interop in every pipeline that serves them:
// - build: build.commonjsOptions.include covers the two files, so
//   @rollup/plugin-commonjs synthesizes their exports (its default include is
//   node_modules only) and the import binds in the shipped bundle;
// - dev: the sharedUmdDefaultExport plugin (apply: 'serve') appends the UMD's
//   own result as the file's default export, after the body that produced it.
//   Vitest needs none of it — its SSR pipeline interops the CJS files itself.
// Consumers import the seams; the seams' `|| self.X` fallback is the last
// resort, not the load-bearing path.
const SHARED_UMD_RE = /shared[/\\](wikiUrl|methodCodec)\.js$/;

function sharedUmdDefaultExport() {
  return {
    name: 'shared-umd-default-export',
    // The production build interops the files through commonjsOptions instead,
    // and Vitest's SSR pipeline already interops the CJS files on its own.
    apply: 'serve',
    transform(code, id) {
      // Vitest runs its own SSR pipeline (process.env.VITEST set) that interops
      // the CJS files on its own; the appended export would flip the files to
      // ESM for it and break its CJS wrapper. Dev's browser pipeline needs it.
      if (process.env.VITEST || this.environment.name !== 'client') return null;
      if (!SHARED_UMD_RE.test(id)) return null;
      const globalName = code.includes('root.MethodCodec')
        ? 'MethodCodec'
        : code.includes('root.WikiUrl')
          ? 'WikiUrl'
          : null;
      if (!globalName) return null;
      // In the dev server the UMD body above evaluates as ESM and publishes
      // itself on `self` before this line runs, so the appended export hands
      // the default import the same object.
      return {
        code: `${code}\nexport default typeof self !== 'undefined' ? self.${globalName} : undefined;\n`,
        map: null,
      };
    },
  };
}

export default defineConfig({
  plugins: [react(), sharedUmdDefaultExport()],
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
  build: {
    commonjsOptions: {
      include: [/node_modules/, SHARED_UMD_RE],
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
    // Vitest's default of one forked worker per core minus one (15 on the
    // factory's 16-core host) puts this suite at ~3.2-3.8 GB peak, every
    // worker holding a jsdom environment, and several agent sessions share
    // that machine, each admitted only when ~4 GB is free. Six workers hold
    // the peak at ~1.9 GB with no time cost (~66 s vs ~64-72 s uncapped);
    // four measured 111-134 s, doubling the run for ~0.5 GB more. The
    // Math.min leaves smaller machines - CI's 4-vCPU runners, a developer
    // laptop - at their own default of cores - 1, so CI is unaffected.
    maxWorkers: Math.min(6, Math.max(1, availableParallelism() - 1)),
  },
});
