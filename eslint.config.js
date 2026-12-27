// Flat ESLint config for the code areas of the repo:
// - backend (CommonJS, Node + Jest in tests)
// - frontend (ESM .js files that contain JSX, React + React Hooks rules)
// - shared (isomorphic CommonJS module)
// - scripts (CommonJS release and packaging scripts run by Node)
// - e2e (CommonJS Playwright suite: Node helpers and browser-context specs)
// - playwright.config.js (CommonJS, loaded by the Playwright runner)
const js = require('@eslint/js');
const globals = require('globals');
const react = require('eslint-plugin-react');
const reactHooks = require('eslint-plugin-react-hooks');

// eslint-plugin-react-hooks ships its flat presets as an array of configs.
const reactHooksRecommended = [].concat(reactHooks.configs.flat.recommended);
const reactHooksRules = Object.assign({}, ...reactHooksRecommended.map((c) => c.rules));

module.exports = [
  {
    ignores: [
      '**/node_modules/**',
      'frontend/dist/**',
      'dist-desktop/**',
      'backend/data/**',
      'coverage/**',
    ],
  },
  js.configs.recommended,
  {
    files: ['backend/src/**/*.js', 'backend/test/**/*.js'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
  },
  {
    files: ['backend/test/**/*.js'],
    languageOptions: {
      globals: { ...globals.node, ...globals.jest },
    },
  },
  {
    // Isomorphic UMD module: `module` in Node, `self` in the browser.
    files: ['shared/**/*.js'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { ...globals.node, self: 'readonly' },
    },
  },
  {
    // Root scripts (release notes, native-module rebuild, packaged smoke
    // test): CommonJS run by plain Node, or by Electron for the probe.
    files: ['scripts/**/*.js'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
  },
  {
    // The Playwright config: CommonJS loaded by the runner, which reads the
    // environment, probes ports and removes the run's data directory on exit.
    files: ['playwright.config.js'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
  },
  {
    // The Playwright end-to-end suite's Node side: the config helpers, global
    // setup, the mocked backend and the fixture helpers. No browser globals
    // here, so a stray `window` or `document` fails lint instead of shipping a
    // TypeError only a run would find.
    files: ['e2e/**/*.js'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
  },
  {
    // The specs reach browser context inside page.evaluate callbacks, so
    // browser globals are declared beside Node's for them only, at any depth
    // under e2e. Playwright's test/expect are imported per spec, so no test
    // globals to declare.
    files: ['e2e/**/*.spec.js'],
    languageOptions: {
      globals: { ...globals.browser },
    },
  },
  {
    // Frontend tests run under Vitest: vite-node executes every module with
    // the Node module-scope `__dirname` available even though the sources are
    // ESM. Declared for tests only — browser code must never reach for it.
    files: ['frontend/src/__tests__/**/*.js'],
    languageOptions: {
      globals: { __dirname: 'readonly' },
    },
  },
  {
    files: ['frontend/src/**/*.js'],
    plugins: {
      react,
      'react-hooks': reactHooks,
    },
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.browser },
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
    },
    settings: {
      react: { version: 'detect' },
    },
    rules: {
      ...react.configs.flat.recommended.rules,
      ...react.configs.flat['jsx-runtime'].rules,
      ...reactHooksRules,
      // The project never uses PropTypes; the API is validated on the backend.
      'react/prop-types': 'off',
      // A compiler rule: state is set where the event that owns it happens
      // (a request keyed by what it asks for, a handler, a render that
      // adjusts state a prop owns), never from an effect's body. The design
      // direction closed every site slice by slice and switched it on in the
      // last one (docs/design/direction.md, section 4.3).
      'react-hooks/set-state-in-effect': 'error',
    },
  },
];
