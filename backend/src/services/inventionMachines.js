const machines = require('../data/invention-machines.json');

function normalize(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}


function getMachine(name) {
  const key = Object.keys(machines).find((k) => normalize(k) === normalize(name));
  if (!key) throw new Error(`Unknown invention machine: ${name}`);
  const machine = machines[key];
  return {
    ...machine,
    key,
    chargesPerItem: machine.machineChargesPerHour / machine.itemsPerHour
  };
}

function getAlchemiser() {
  return getMachine('alchemiser');
}

function listMachines() {
  return Object.keys(machines);
}

// The wiki page a machine's row cites: the decoded article title of its
// wikiUrl, the same canonical shape the methods' wiki_page stores.
function wikiPageFromUrl(url) {
  const marker = '/w/';
  const at = String(url || '').indexOf(marker);
  if (at === -1) return null;
  try {
    return decodeURIComponent(String(url).slice(at + marker.length)).replace(/_/g, ' ');
  } catch {
    return null;
  }
}

// The machines' rows for the calculators' structural checks
// (test/calculatorsNoMethodDuplicates.test.js): one entry per machine with the
// page it cites, its one skill — the Invention level the profile gate reads —
// and the items its conversions produce. The alchemiser processes an item the
// player picks, so it states no output of its own.
function listRows() {
  return listMachines().map((key) => {
    const machine = getMachine(key);
    return {
      calculator: 'machines',
      label: machine.name,
      wiki_page: wikiPageFromUrl(machine.wikiUrl),
      skill: 'Invention',
      outputs: (machine.conversions || []).map(([, output]) => ({ name: output }))
    };
  });
}

// A machine's single requirement - its Invention level - against a stored
// profile's skills ([{skill, level}]). Numeric data only, no label parsing:
// the answer is the required level and the character's own, or an honest
// null when the profile carries no Invention row (never a guessed level).
function requirementFor(machine, skills) {
  const needed = Number.isFinite(machine && machine.inventionLevel)
    ? machine.inventionLevel
    : null;
  const entry = (Array.isArray(skills) ? skills : []).find(
    (skill) => skill && String(skill.skill).trim().toLowerCase() === 'invention'
  );
  const have = entry && Number.isFinite(entry.level) ? entry.level : null;
  const met = needed !== null && have !== null && have >= needed;
  return {
    met,
    missing: met ? [] : [{ type: 'skill', skill: 'Invention', needed, have }]
  };
}

module.exports = { getMachine, getAlchemiser, listMachines, listRows, requirementFor, normalize };