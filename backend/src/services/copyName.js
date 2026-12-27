// The one '<name> (copy)' builder for every duplicate route (issue #1185):
// routes/methods.js and routes/guides.js used to carry byte-identical private
// copies, so #1147's reserve-the-suffix fix had to land twice. Worse, both cut
// with String.prototype.slice, which counts UTF-16 code units: a name whose
// astral character (emoji and every other outside-the-BMP character, common
// in player naming) straddled the cut stored a lone surrogate — mojibake in
// the app.
//
// Semantics: reserve ' (copy)' before truncating to NAME_MAX (parseName's
// ceiling, the limit update validation enforces), then back off one code unit
// when the character at the cut is a high surrogate, so a surrogate pair the
// slice would split loses the whole character instead of leaving half of it
// behind. The result ends with ' (copy)', is at most NAME_MAX code units, and
// stays well-formed for well-formed input — it passes parseName. Names whose
// character at the cut is not a high surrogate come out byte-identical to the
// old slice-only formula.
const { NAME_MAX } = require('../middleware/validate');

const COPY_SUFFIX = ' (copy)';

function copyName(name) {
  const source = String(name);
  const keep = Math.max(0, NAME_MAX - COPY_SUFFIX.length);
  let cut = source.slice(0, keep);
  const lastUnit = cut.charCodeAt(cut.length - 1);
  // 0xD800-0xDBFF is a high surrogate; a well-formed name never ends on one,
  // so the cut landed between the halves of a pair (or the name itself ended
  // on a lone high surrogate). Dropping it leaves intact text either way.
  if (lastUnit >= 0xd800 && lastUnit <= 0xdbff) {
    cut = cut.slice(0, -1);
  }
  return cut + COPY_SUFFIX;
}

module.exports = { copyName };
