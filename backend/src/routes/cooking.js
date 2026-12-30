const express = require('express');

const router = express.Router();
const cookingHarvest = require('../services/cookingHarvest');

// The Cooking food harvest lifecycle. Like the other harvests, wiki work
// starts only on a POST (or in the startup refresh): the status read never
// starts a run. The harvested foods are served read-only, at live prices,
// by GET /api/calculators/skill/cooking.

// POST /api/cooking/harvest - kick a background re-harvest of the bucket.
router.post('/harvest', (req, res) => {
  if (cookingHarvest.isRunning()) {
    return res.status(409).json({ error: { message: 'Cooking harvest already running', status: 409 } });
  }
  cookingHarvest.runCookingHarvest();
  return res.status(202).json({ status: 'running' });
});

// GET /api/cooking/harvest-status - the latest run's lifecycle ({ status,
// failed_at, progress while running) and the last success under last_success.
router.get('/harvest-status', (req, res) => {
  res.json(cookingHarvest.getCookingHarvestStatus());
});

module.exports = router;
