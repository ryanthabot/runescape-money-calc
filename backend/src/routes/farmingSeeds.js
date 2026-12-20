const express = require('express');

const router = express.Router();
const farmingSeedHarvest = require('../services/farmingSeedHarvest');

// The Farming seed harvest lifecycle. Like the other harvests, wiki work
// starts only on a POST (or in the startup refresh): the status read never
// starts a run, and nothing here serves the harvested seeds yet (the Farming
// calculator is a later part).

// POST /api/farming/harvest - kick a background re-harvest of the bucket.
router.post('/harvest', (req, res) => {
  if (farmingSeedHarvest.isRunning()) {
    return res.status(409).json({ error: { message: 'Farming seed harvest already running', status: 409 } });
  }
  farmingSeedHarvest.runFarmingSeedHarvest();
  return res.status(202).json({ status: 'running' });
});

// GET /api/farming/harvest-status - lifecycle + counters of the last run.
router.get('/harvest-status', (req, res) => {
  res.json(farmingSeedHarvest.getFarmingSeedHarvestStatus());
});

module.exports = router;
