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

module.exports = { getMachine, getAlchemiser, listMachines, requirementFor, normalize };