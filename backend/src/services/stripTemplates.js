// Remove every wiki template, content included, innermost first: the normal
// form of repeatedly deleting '{{' text '}}' with no brace inside. One
// left-to-right pass over a stack does it: a '}}' consumes the nearest
// unmatched '{{' when no brace survives between them. The do/while loop this
// replaces removed only the innermost level per pass, so text nested N levels
// deep cost N full-string scans: quadratic in depth x length (#839 on the
// guide sync's stripWikitext, #930 on the seasonal harvest's notes cells,
// where nesting like {{font|{{tooltip|...}}}} is ordinary).
//
// A standalone module rather than part of wiki.js: seasonalPatterns.js is
// pure by design (no database, no HTTP) and must not import the upstream
// client, and both callers strip the same wiki text, so the algorithm lives
// once here.
module.exports = { stripTemplates };

function stripTemplates(text) {
  const stack = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    stack.push(ch);
    if (ch !== '}') continue;
    const n = stack.length;
    if (n < 2 || stack[n - 2] !== '}') continue; // need an adjacent '}}'
    let j = n - 3;
    while (j >= 0 && stack[j] !== '{' && stack[j] !== '}') j--; // skip text
    if (j >= 1 && stack[j] === '{' && stack[j - 1] === '{') {
      stack.length = j - 1; // drop '{{' through '}}' and everything between
    }
  }
  return stack.join('');
}
