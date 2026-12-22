// Scratch equivalence probe for #930 (not part of the repo): the old do/while
// stripper vs the new shared stack stripper must agree byte-for-byte.
const { stripTemplates } = require('C:/Users/ourde/.codeden/wt/runescape-calc/024fd75e/backend/src/services/stripTemplates.js');

function oldStrip(value) {
  let previous;
  do {
    previous = value;
    value = value.replace(/\{\{[^{}]*\}\}/g, '');
  } while (value !== previous);
  return value;
}

const corpus = [
  '',
  'no templates here',
  '{{font|{{tooltip|hidden|shown}}}} ordinary nesting',
  'Before {{font|color=red|{{tooltip|hidden|shown}}}} after',
  'A {{font|{{font|{{font|{{font|{{font|{{font|x}}}}}}}}}}}} B',
  '{{a}}{{b}}{{c}} sequential same-level',
  '{{a|{{b}}}} and {{c|{{d|{{e}}}}}} mixed depths',
  '{{unclosed template',
  'stray }} closer',
  '{not a template}',
  '{{{1|default}}}',
  '{{#if:{{{1|}}}|yes|no}}',
  '{{quote|text with [[link|label]] inside}}',
  '{{updated|1 January 2026}} see [[Update:Foo|the update]]',
  '{{{{{{x}}}}}}',
  '{{a|b={{c|d={{e|f}}}}}}|{{g}}',
  '}} {{ }} {{',
  '{{t|1=literal {{ is fine}}',
  'dates [[5 May]] [[2027]] {{font|green}} text',
  'x'.repeat(50) + '{{a|{{b}}}}' + 'y'.repeat(50)
];

// Random fuzz too: braces, pipes and letters.
let seed = 12345;
function rand(n) { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; }
const alphabet = ['{', '}', '|', 'a', 'b', 'x', '=', ' ', '[', ']'];
for (let i = 0; i < 20000; i++) {
  const len = 1 + rand(40);
  let s = '';
  for (let j = 0; j < len; j++) s += alphabet[rand(alphabet.length)];
  corpus.push(s);
}

let mismatches = 0;
for (const input of corpus) {
  const a = oldStrip(input);
  const b = stripTemplates(input);
  if (a !== b) {
    mismatches++;
    console.log('MISMATCH on', JSON.stringify(input.slice(0, 80)), 'old=', JSON.stringify(a), 'new=', JSON.stringify(b));
  }
}
console.log(mismatches === 0 ? `EQUIVALENT: ${corpus.length} inputs, zero mismatches` : `${mismatches} mismatches`);
process.exit(mismatches === 0 ? 0 : 1);
