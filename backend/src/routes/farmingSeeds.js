const express = require('express');

const router = express.Router();
const farmingSeedHarvest = require('../services/farmingSeedHarvest');

// The Farming seed harvest lifecycle. Like the other harvests, wiki work
// starts only on a POST (or in the startup refresh): the status read never
// starts a run. The harvested seeds are served read-only by
// GET /api/calculators/farming.

// POST /api/farming/harvest - kick a background re-harvest of the bucket.
router.post('/harvest', (req, res) => {
  if (farmingSeedHarvest.isRunning()) {
    return res.status(409).json({ error: { message: 'Farming seed harvest already running', status: 409 } });
  }
  farmingSeedHarvest.runFarmingSeedHarvest();
  return res.status(202).json({ status: 'running' });
});

// GET /api/farming/harvest-status - the latest run's lifecycle ({ status,
// failed_at, progress while running) and the last success under last_success.
router.get('/harvest-status', (req, res) => {
  res.json(farmingSeedHarvest.getFarmingSeedHarvestStatus());
});

module.exports = router;
