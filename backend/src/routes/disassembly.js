const express = require('express');

const router = express.Router();
const disassemblyHarvest = require('../services/disassemblyHarvest');

// The disassembly harvest's lifecycle. Like the other harvests, wiki work
// starts only on a POST (or in the startup refresh): the status read never
// starts a run, and nothing here serves the harvested profiles yet (the
// cost-per-component calculator is the next part of Goal 7).

// POST /api/disassembly/harvest — kick a background re-harvest of the bucket.
router.post('/harvest', (req, res) => {
  if (disassemblyHarvest.isRunning()) {
    return res.status(409).json({ error: { message: 'Disassembly harvest already running', status: 409 } });
  }
  disassemblyHarvest.runDisassemblyHarvest();
  return res.status(202).json({ status: 'running' });
});

// GET /api/disassembly/harvest-status — the latest run's lifecycle ({ status,
// failed_at, progress while running) and the last success under last_success.
router.get('/harvest-status', (req, res) => {
  res.json(disassemblyHarvest.getDisassemblyHarvestStatus());
});

module.exports = router;
