// The one string ordering for every machine-read sort in the backend:
// UTF-16 code-unit order — the `<` / `>` comparison on the stringified
// operands (issue #879).
//
// String.prototype.localeCompare collates by the machine's default locale,
// so the same rows answer in a different order under another OS locale or
// ICU build: every JSON ordering this module is used for — response sorts,
// tie-breaks, the #848 page fingerprint — must look the same on every
// install. A fixed-locale Intl.Collator ('en') was considered and declined
// for these sorts: its answer is machine-independent but still moves when
// the bundled ICU data changes between Electron/Node upgrades, while
// code-unit order is fixed forever. That trades away human alphabetical
// niceties (a lowercase-first word sorts after all Title Case ones, an
// accented letter sorts after ASCII z), which is negligible here: wiki and
// user-entered names are overwhelmingly Title Case ASCII, and a stable,
// meaningless order beats an unstable meaningful one. If a surface ever
// needs true human alphabetical order, decide it here as a second named
// comparator with its locale pinned — never with a bare localeCompare at a
// call site.
//
// Operands are stringified exactly as the call sites did with String(x),
// so numbers and null keep the spelling they always had.
module.exports = {
  compareCodeUnits(a, b) {
    const left = String(a);
    const right = String(b);
    return left < right ? -1 : left > right ? 1 : 0;
  }
};
