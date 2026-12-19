const machines = require('../data/invention-machines.json');

// Attributed, wiki-documented constants for the Invention machines.
// backend/src/data/invention-machines.json carries the source page and the
// date it was read; nothing here is guessed.

// A machine's constants, with the per-item charge cost derived from the
// hourly budget so the two can never disagree. The route parameter is a
// slug: case, spaces and underscores are folded to hyphens, so
// "Plank maker", "plank_maker" and "plank-maker" all resolve alike.
function getMachine(name) {
  if (name === undefined || name === null) return null;
  const key = String(name).trim().toLowerCase().replace(/[\s_]+/g, '-');
  const machine = machines[key];
  if (!machine) return null;
  return {
    ...machine,
    id: key,
    chargesPerItem: machine.machineChargesPerHour / machine.itemsPerHour
  };
}

// The Mk I alchemiser's constants.
function getAlchemiser() {
  const machine = getMachine('alchemiser');
  if (!machine) throw new Error('Alchemiser constants are missing');
  return machine;
}

module.exports = { getMachine, getAlchemiser };
