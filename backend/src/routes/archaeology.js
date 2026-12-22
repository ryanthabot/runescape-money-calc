const express = require('express');

const router = express.Router();
const archaeologyHarvest = require('../services/archaeologyHarvest');

// The Archaeology collection harvest's lifecycle. Like the other harvests,
// wiki work starts only on a POST (or in the startup refresh): the status read
// never starts a run, and nothing here serves the harvested data yet (the
// collection calculator is the next part of Goal 7).

// POST /api/archaeology/harvest — kick a background re-harvest of the buckets.
router.post('/harvest', (req, res) => {
  if (archaeologyHarvest.isRunning()) {
    return res.status(409).json({ error: { message: 'Archaeology harvest already running', status: 409 } });
  }
  archaeologyHarvest.runArchaeologyHarvest();
  return res.status(202).json({ status: 'running' });
});

// GET /api/archaeology/harvest-status — the latest run's lifecycle ({ status,
// failed_at, progress while running) and the last success under last_success.
router.get('/harvest-status', (req, res) => {
  res.json(archaeologyHarvest.getArchaeologyHarvestStatus());
});

module.exports = router;
