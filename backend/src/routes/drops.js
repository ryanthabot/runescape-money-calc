const express = require('express');

const router = express.Router();
const dropHarvest = require('../services/dropHarvest');

// The drop harvest's lifecycle. Like the other harvests, wiki work starts only
// on a POST (or in the startup refresh): the status read never starts a run,
// and nothing here serves the harvested drop data yet (the PvM calculator
// routes come with Goal 7's next part).

// POST /api/drops/harvest — kick a background re-harvest of both buckets.
router.post('/harvest', (req, res) => {
  if (dropHarvest.isRunning()) {
    return res.status(409).json({ error: { message: 'Drop harvest already running', status: 409 } });
  }
  dropHarvest.runDropHarvest();
  return res.status(202).json({ status: 'running' });
});

// GET /api/drops/harvest-status — the latest run's lifecycle ({ status,
// failed_at, progress while running) and the last success under last_success.
router.get('/harvest-status', (req, res) => {
  res.json(dropHarvest.getDropsHarvestStatus());
});

module.exports = router;
