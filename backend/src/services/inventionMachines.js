const machines = require('../data/invention-machines.json');

// Attributed, wiki-documented constants for the Invention machines.
// backend/src/data/invention-machines.json carries the source page and the
// date it was read; nothing here is guessed.

// The Mk I alchemiser's constants, with the per-item charge cost derived from
// the hourly budget so the two can never disagree.
function getAlchemiser() {
  const machine = machines.alchemiser;
  if (!machine) throw new Error('Alchemiser constants are missing');
  return {
    ...machine,
    chargesPerItem: machine.machineChargesPerHour / machine.itemsPerHour
  };
}

module.exports = { getAlchemiser };
