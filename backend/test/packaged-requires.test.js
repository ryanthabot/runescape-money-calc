// The packaged app must ship every module its code requires. Regression
// guard for a packaged app that could not start: backend/src/middleware/
// validate.js requires shared/wikiUrl, and electron-builder's `build.files`
// did not package shared/, so the shell's require of the backend threw.
//
// electron-builder packages the positive patterns of `build.files` minus the
// negated ones. This walks the JavaScript that runs inside the packaged app
// (backend/src and desktop) and checks each require against those patterns
// without building anything; it reads files only. The real check is still
// scripts/smoke-packaged.js starting the packaged app after a build.
const fs = require('fs');
const { builtinModules } = require('module');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const backendJson = JSON.parse(fs.readFileSync(path.join(root, 'backend', 'package.json'), 'utf8'));

// Where the JavaScript that runs inside the packaged app lives.
const CODE_ROOTS = ['backend/src', 'desktop'];

const REQUIRE = /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

// "desktop/**" packages the desktop folder; "!desktop/build-icon.js" leaves
// one file out; "backend/package.json" packages one file.
function ruleOf(pattern) {
  const negated = pattern.startsWith('!');
  const prefix = path.resolve(root, negated ? pattern.slice(1) : pattern).replace(/[\\/]\*\*$/, '');
  return { negated, prefix };
}

function isPackaged(target) {
  for (const pattern of packageJson.build.files) {
    const rule = ruleOf(pattern);
    if (rule.negated && (target === rule.prefix || target.startsWith(rule.prefix + path.sep))) return false;
  }
  return packageJson.build.files.some((pattern) => {
    const rule = ruleOf(pattern);
    return !rule.negated && (target === rule.prefix || target.startsWith(rule.prefix + path.sep));
  });
}

// The production dependencies a file's own package installs into the app:
// the backend's for backend code, the root's for the shell.
function packagedDependencies(file) {
  const manifest = file.startsWith(path.join(root, 'backend') + path.sep) ? backendJson : packageJson;
  return new Set(Object.keys(manifest.dependencies || {}));
}

function resolveRelative(fromDir, specifier) {
  const base = path.resolve(fromDir, specifier);
  return [base, `${base}.js`, `${base}.json`, path.join(base, 'index.js')].find(
    (candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile()
  );
}

// Every require in the shipped code that the package cannot satisfy.
function unshippedRequires() {
  const problems = [];
  const isBuiltin = (specifier) =>
    specifier === 'electron' || specifier.startsWith('node:') || builtinModules.includes(specifier);

  for (const codeRoot of CODE_ROOTS) {
    const dependencies = packagedDependencies(path.join(root, codeRoot, 'x.js'));
    for (const file of walk(path.join(root, codeRoot))) {
      const relative = path.relative(root, file).split(path.sep).join('/');
      if (!isPackaged(file)) continue; // not in the app, e.g. desktop/build-icon.js
      const source = fs.readFileSync(file, 'utf8');
      for (const match of source.matchAll(REQUIRE)) {
        const specifier = match[1];
        if (isBuiltin(specifier)) continue;
        if (!specifier.startsWith('.')) {
          if (!dependencies.has(specifier)) {
            problems.push(`${relative}: requires "${specifier}", which is not one of its package's production dependencies`);
          }
          continue;
        }
        const target = resolveRelative(path.dirname(file), specifier);
        if (!target) {
          problems.push(`${relative}: requires "${specifier}", which resolves to nothing`);
        } else if (!isPackaged(target)) {
          problems.push(
            `${relative}: requires "${specifier}", and build.files does not package ${path.relative(root, target).split(path.sep).join('/')}`,
          );
        }
      }
    }
  }
  return problems;
}

describe('the packaged app ships every module its code requires', () => {
  it('finds the JavaScript that runs inside the app', () => {
    const files = CODE_ROOTS.flatMap((codeRoot) => walk(path.join(root, codeRoot)));
    expect(files.map((file) => path.relative(root, file).split(path.sep).join('/'))).toEqual(
      expect.arrayContaining(['backend/src/index.js', 'backend/src/middleware/validate.js', 'desktop/main.js'])
    );
  });

  it('packages the app\'s own source beside its dependencies', () => {
    const wanted = ['desktop/**', 'backend/src/**', 'backend/node_modules/**', 'frontend/dist/**', 'shared/**'];
    const missing = wanted.filter((pattern) => !packageJson.build.files.includes(pattern));
    expect(missing).toEqual([]);
  });

  it('reads build.files patterns with a positive and a negative form', () => {
    expect(isPackaged(path.join(root, 'backend', 'src', 'index.js'))).toBe(true);
    expect(isPackaged(path.join(root, 'backend', 'src', 'models', 'database.js'))).toBe(true);
    expect(isPackaged(path.join(root, 'backend', 'node_modules', 'express', 'index.js'))).toBe(true);
    expect(isPackaged(path.join(root, 'backend', 'package.json'))).toBe(true);
    expect(isPackaged(path.join(root, 'desktop', 'main.js'))).toBe(true);
    expect(isPackaged(path.join(root, 'desktop', 'build-icon.js'))).toBe(false);
    expect(isPackaged(path.join(root, 'backend', 'node_modules', '.bin', 'jest.cmd'))).toBe(false);
    expect(isPackaged(path.join(root, 'backend', 'test', 'setup.js'))).toBe(false);
    expect(isPackaged(path.join(root, 'backend', 'src-other', 'x.js'))).toBe(false);
    // The review ledger ships as the main file plus its batch folder (issue
    // #1274): backend/src/** packages both, the audit's batch files included.
    expect(isPackaged(path.join(root, 'backend', 'src', 'data', 'method-reviews.json'))).toBe(true);
    expect(isPackaged(path.join(root, 'backend', 'src', 'data', 'method-reviews', 'batch-001.json'))).toBe(true);
  });

  it('resolves a relative require the way Node does', () => {
    const from = path.join(root, 'backend', 'src', 'middleware');
    expect(resolveRelative(from, '../services/wiki')).toBe(path.join(root, 'backend', 'src', 'services', 'wiki.js'));
    expect(resolveRelative(from, '../../../shared/wikiUrl')).toBe(path.join(root, 'shared', 'wikiUrl.js'));
    expect(resolveRelative(path.join(root, 'backend', 'src', 'services'), '../data/invention-machines.json')).toBe(
      path.join(root, 'backend', 'src', 'data', 'invention-machines.json')
    );
  });

  it('ships what backend/src and desktop require, or the packaged app cannot start', () => {
    expect(unshippedRequires()).toEqual([]);
  });
});
