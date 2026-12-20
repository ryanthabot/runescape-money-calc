// RFC 4180 field escaper shared by every CSV export (the trade log's and the
// portfolio snapshot's): quote when the value contains a comma, double quote,
// CR or LF; double any embedded double quotes.
//
// Formula-injection guard for text cells: a cell whose text begins with =, +,
// -, @, a tab (0x09) or a carriage return (0x0D) is evaluated as a formula
// when the export opens in Excel or LibreOffice, and those characters reach
// this writer from player-entered notes and from wiki-sourced item names
// (upstream-controlled catalogue text). Any such cell is prefixed with a
// single quote - Excel's own text-prefix character, the standard remedy for
// OWASP's CSV-injection class - so it imports as plain text and cannot
// execute. The write validators trim leading whitespace today, so no current
// writer stores a tab- or CR-leading value, but this guard is the exported
// file's last line of defence and must not depend on every current and
// future writer trimming correctly. The trade-off: a neutralized cell
// carries that leading apostrophe if the file is imported or read by a tool
// that does not hide the prefix character; re-parsing an export strips
// nothing.
//
// A cell the route knows is numeric goes through csvNumber instead. A signed
// figure - the portfolio's P/L, a net worth, a quantity held after sells
// exceed buys - begins with '-' when it is a loss, and that minus is a sign,
// not a formula: prefixing it would import the loss as text a spreadsheet
// cannot sum, silently dropping it from any total. Numbers need no guard and
// never need RFC 4180 quoting.
const FORMULA_PREFIX = /^[\t\r=+@-]/;

function csvField(value) {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (FORMULA_PREFIX.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

// A numeric cell the route computed itself: its plain spelling, so a negative
// figure stays a number. Unknown figures stay empty, exactly like csvField.
function csvNumber(value) {
  if (value === null || value === undefined) return '';
  return String(value);
}

module.exports = { csvField, csvNumber };
