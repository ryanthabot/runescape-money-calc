const express = require('express');

const router = express.Router();
const bonusesHarvest = require('../services/bonusesHarvest');

// The equipment-bonuses harvest lifecycle. Like the other harvests, wiki work
// starts only on a POST (or in the startup refresh): the status read never
// starts a run, and nothing here serves the harvested stats yet (the item-page
// stats and comparison views come with later parts).

// POST /api/bonuses/harvest — kick a background re-harvest of the bucket.
router.post('/harvest', (req, res) => {
  if (bonusesHarvest.isRunning()) {
    return res.status(409).json({ error: { message: 'Equipment bonuses harvest already running', status: 409 } });
  }
  bonusesHarvest.runBonusesHarvest();
  return res.status(202).json({ status: 'running' });
});

// GET /api/bonuses/harvest-status — lifecycle + counters of the last run.
router.get('/harvest-status', (req, res) => {
  res.json(bonusesHarvest.getBonusesHarvestStatus());
});

module.exports = router;
