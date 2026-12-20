const machines = require('../data/invention-machines.json');

// Attributed, wiki-documented constants for the Invention machines.
// backend/src/data/invention-machines.json carries the source page and the
// date it was read; nothing here is guessed.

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

module.exports = { getMachine, getAlchemiser, listMachines, normalize };