// Startup refresh of wiki-derived content. Prices update continuously (the
// market poller), but the wiki methods harvest and the guides sync used to
// run only when their table was empty or a user clicked — so wiki content
// could silently freeze for weeks while prices moved (audit 2026-12-17
// §7.8: one harvest 70.8 days old). On every server start this checks the
// age of the last harvest / sync and re-runs the stale ones in the
// background: never blocks server readiness, never crashes the process on
// failure — failures are logged and land in methods_status / sync_status
// where the status endpoints report them as 'error'.
//
// An interrupted pass repairs itself: wikiHarvest reports a stored 'running'
// without a live run as 'error', and guideSync reports a stored 'syncing'
// without a live run the same way; the next sync resumes from the stored
// cursor instead of starting over.

const wikiHarvest = require('./wikiHarvest');
const guideSync = require('./guideSync');
const shopHarvest = require('./shopHarvest');
const dropHarvest = require('./dropHarvest');
const archaeologyHarvest = require('./archaeologyHarvest');
const disassemblyHarvest = require('./disassemblyHarvest');
const bonusesHarvest = require('./bonusesHarvest');
const geCatalogueHarvest = require('./geCatalogueHarvest');
const newsHarvest = require('./newsHarvest');
const updateHarvest = require('./updateHarvest');
const farmingSeedHarvest = require('./farmingSeedHarvest');
const cookingHarvest = require('./cookingHarvest');
const seasonalHarvest = require('./seasonalHarvest');
const wikiTitles = require('./wikiTitles');
const reviewLedger = require('./reviewLedger');
const harvestStatus = require('./harvestStatus');

// One threshold for every harvest and sync. Wiki content changes slowly; a
// week-old snapshot is still trustworthy context, and every restart re-checks.
// (The GE catalogue harvest carries its own configurable threshold — its walk
// is much larger, so its staleness is decided in geCatalogueHarvest.)
const REFRESH_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// Missing, unparseable, or older than the threshold all count as stale — a
// fresh install has no timestamps at all and must still populate.
function isStale(iso) {
  if (!iso) return true;
  const ageMs = Date.now() - Date.parse(iso);
  return !Number.isFinite(ageMs) || ageMs > REFRESH_MAX_AGE_MS;
}

// Harvest when the last one is missing or older than the threshold and no
// run is in flight. Returns true when a harvest was started.
function refreshMethods() {
  if (wikiHarvest.isRunning()) return false;
  if (!isStale(harvestStatus.lastSuccessAt(wikiHarvest.getMethodsHarvestStatus()))) return false;
  console.log('[wiki-refresh] methods harvest is stale or missing — starting background harvest');
  wikiHarvest.runMethodsHarvest(); // fire-and-forget; failures land in methods_status
  return true;
}

// Sync when the last one is missing or older than the threshold. startSync
// no-ops (returns false) when a sync is already running in this process.
function refreshGuides() {
  if (!isStale(guideSync.getLastSync())) return false;
  const started = guideSync.startSync();
  if (started) {
    console.log('[wiki-refresh] guides sync is stale or missing — starting background sync');
  }
  return started;
}

// Harvest shop prices when the last run is missing or older than the
// threshold and no run is in flight. Returns true when a harvest started.
function refreshShops() {
  if (shopHarvest.isRunning()) return false;
  if (!isStale(harvestStatus.lastSuccessAt(shopHarvest.getShopHarvestStatus()))) return false;
  console.log('[wiki-refresh] shop harvest is stale or missing — starting background harvest');
  shopHarvest.runShopHarvest(); // fire-and-forget; failures land in shops_status
  return true;
}

// Harvest drop tables when the last run is missing or older than the
// threshold and no run is in flight. Returns true when a harvest started.
function refreshDrops() {
  if (dropHarvest.isRunning()) return false;
  if (!isStale(harvestStatus.lastSuccessAt(dropHarvest.getDropsHarvestStatus()))) return false;
  console.log('[wiki-refresh] drop harvest is stale or missing — starting background harvest');
  dropHarvest.runDropHarvest(); // fire-and-forget; failures land in drops_status
  return true;
}

// Harvest Archaeology collections when the last run is missing or older than
// the threshold and no run is in flight. Returns true when a harvest started.
function refreshArchaeology() {
  if (archaeologyHarvest.isRunning()) return false;
  if (!isStale(harvestStatus.lastSuccessAt(archaeologyHarvest.getArchaeologyHarvestStatus()))) return false;
  console.log('[wiki-refresh] archaeology harvest is stale or missing — starting background harvest');
  archaeologyHarvest.runArchaeologyHarvest(); // fire-and-forget; failures land in archaeology_status
  return true;
}

// Harvest equipment bonuses when the last run is missing or older than the
// threshold and no run is in flight. Returns true when a harvest started.
function refreshBonuses() {
  if (bonusesHarvest.isRunning()) return false;
  if (!isStale(harvestStatus.lastSuccessAt(bonusesHarvest.getBonusesHarvestStatus()))) return false;
  console.log('[wiki-refresh] equipment bonuses harvest is stale or missing — starting background harvest');
  bonusesHarvest.runBonusesHarvest(); // fire-and-forget; failures land in bonuses_status
  return true;
}

// Harvest the wiki Update index when the last run is missing or older than
// the threshold and no run is in flight. Returns true when a harvest started.
// Started before the news refresh: the index is what the announcement join
// reads, so on a fresh install it begins populating while the feed downloads.
function refreshUpdates() {
  if (updateHarvest.isRunning()) return false;
  if (!isStale(harvestStatus.lastSuccessAt(updateHarvest.getUpdateHarvestStatus()))) return false;
  console.log('[wiki-refresh] update index harvest is stale or missing - starting background harvest');
  updateHarvest.runUpdateHarvest(); // fire-and-forget; failures land in wiki_updates_status
  return true;
}

// Harvest Jagex news when the last run is missing or older than the feed's
// own ttl (with a sane default) and no run is in flight. Returns true when a
// harvest started.
function refreshNews() {
  if (newsHarvest.isRunning()) return false;
  const status = newsHarvest.getNewsHarvestStatus();
  if (!newsHarvest.isStale(harvestStatus.lastSuccessAt(status), status.ttl_minutes)) return false;
  console.log('[wiki-refresh] news harvest is stale or missing - starting background harvest');
  newsHarvest.runNewsHarvest(); // fire-and-forget; failures land in news_status
  return true;
}

// Harvest Invention disassembly profiles when the last run is missing or
// older than the threshold and no run is in flight. Returns true when a
// harvest started.
function refreshDisassembly() {
  if (disassemblyHarvest.isRunning()) return false;
  if (!isStale(harvestStatus.lastSuccessAt(disassemblyHarvest.getDisassemblyHarvestStatus()))) return false;
  console.log('[wiki-refresh] disassembly harvest is stale or missing — starting background harvest');
  disassemblyHarvest.runDisassemblyHarvest(); // fire-and-forget; failures land in disassembly_status
  return true;
}

// Re-walk Jagex's GE catalogue when the last run is missing or older than
// its configurable threshold and no run is in flight. Returns true when a
// harvest started.
function refreshGeCatalogue() {
  if (geCatalogueHarvest.isRunning()) return false;
  if (!geCatalogueHarvest.isStale()) return false;
  console.log('[wiki-refresh] GE catalogue harvest is stale or missing — starting background harvest');
  geCatalogueHarvest.runGeCatalogueHarvest(); // fire-and-forget; failures land in ge_catalogue_status
  return true;
}

// Harvest Farming seeds when the last run is missing or older than the
// threshold and no run in flight. Returns true when a harvest started.
function refreshFarmingSeeds() {
  if (farmingSeedHarvest.isRunning()) return false;
  if (!isStale(harvestStatus.lastSuccessAt(farmingSeedHarvest.getFarmingSeedHarvestStatus()))) return false;
  console.log('[wiki-refresh] farming seed harvest is stale or missing — starting background harvest');
  farmingSeedHarvest.runFarmingSeedHarvest(); // fire-and-forget; failures land in farming_seeds_status
  return true;
}

// Harvest the Cooking foods when the last run is missing or older than the
// threshold and no run is in flight. Returns true when a harvest started.
function refreshCookingFoods() {
  if (cookingHarvest.isRunning()) return false;
  if (!isStale(harvestStatus.lastSuccessAt(cookingHarvest.getCookingHarvestStatus()))) return false;
  console.log('[wiki-refresh] cooking food harvest is stale or missing — starting background harvest');
  cookingHarvest.runCookingHarvest(); // fire-and-forget; failures land in cooking_foods_status
  return true;
}

// Harvest the seasonal event calendar when the last run is missing or older
// than the threshold and no run is in flight. Returns true when a harvest
// started. The run rejects on failure (the route reports it as 502/504), so
// the background kick catches it here; the harvest's own status write already
// records the failure as seasonal_status 'error'.
function refreshSeasonal() {
  if (seasonalHarvest.isRunning()) return false;
  const lastSuccess = seasonalHarvest.getSeasonalRefreshStatus().last_success;
  if (!isStale(lastSuccess && lastSuccess.harvested_at)) return false;
  console.log('[wiki-refresh] seasonal calendar harvest is stale or missing — starting background harvest');
  seasonalHarvest.runSeasonalRefresh().catch((err) => {
    console.log('[wiki-refresh] seasonal refresh failed, will retry next time:', err && err.message);
  });
  return true;
}

// Kick every refresh in the background. Never throws: a failure to even
// decide (e.g. an unreadable database) is logged, and the run functions
// record their own failures into the status endpoints.
function startWikiRefresh() {
  // Apply the review ledger even when no harvest is stale: the ledger is a
  // repository file that changes with the app, so a shipped entry reaches the
  // stored rows on the next launch. Idempotent, and a ledger problem is only
  // logged.
  try {
    reviewLedger.applyReviewLedger();
  } catch (err) {
    console.error('[wiki-refresh] review ledger could not be applied:', err.message);
  }
  try {
    refreshMethods();
  } catch (err) {
    console.error('[wiki-refresh] methods refresh could not start:', err.message);
  }
  try {
    refreshGuides();
  } catch (err) {
    console.error('[wiki-refresh] guides refresh could not start:', err.message);
  }
  try {
    refreshShops();
  } catch (err) {
    console.error('[wiki-refresh] shop refresh could not start:', err.message);
  }
  try {
    refreshDrops();
  } catch (err) {
    console.error('[wiki-refresh] drop refresh could not start:', err.message);
  }
  try {
    refreshArchaeology();
  } catch (err) {
    console.error('[wiki-refresh] archaeology refresh could not start:', err.message);
  }
  try {
    refreshBonuses();
  } catch (err) {
    console.error('[wiki-refresh] equipment bonuses refresh could not start:', err.message);
  }
  try {
    refreshDisassembly();
  } catch (err) {
    console.error('[wiki-refresh] disassembly refresh could not start:', err.message);
  }
  try {
    refreshGeCatalogue();
  } catch (err) {
    console.error('[wiki-refresh] GE catalogue refresh could not start:', err.message);
  }
  try {
    refreshUpdates();
  } catch (err) {
    console.error('[wiki-refresh] update index refresh could not start:', err.message);
  }
  try {
    refreshNews();
  } catch (err) {
    console.error('[wiki-refresh] news refresh could not start:', err.message);
  }
  try {
    refreshFarmingSeeds();
  } catch (err) {
    console.error('[wiki-refresh] farming seed refresh could not start:', err.message);
  }
  try {
    refreshCookingFoods();
  } catch (err) {
    console.error('[wiki-refresh] cooking food refresh could not start:', err.message);
  }
  try {
    refreshSeasonal();
  } catch (err) {
    console.error('[wiki-refresh] seasonal refresh could not start:', err.message);
  }
  // Resolve requirement labels to canonical wiki pages in the background.
  // Never blocks readiness; failures are logged and retried next time.
  try {
    if (wikiTitles && typeof wikiTitles.resolvePendingTitles === 'function') {
      Promise.resolve()
        .then(() => wikiTitles.resolvePendingTitles())
        .catch((err) => {
          console.log('[wiki-titles] resolution failed, will retry next time:', err && err.message);
        });
    }
  } catch (err) {
    console.log('[wiki-titles] resolution failed, will retry next time:', err && err.message);
  }
}

module.exports = { REFRESH_MAX_AGE_MS, startWikiRefresh, refreshShops, refreshDrops, refreshArchaeology, refreshBonuses, refreshDisassembly, refreshGeCatalogue, refreshUpdates, refreshNews, refreshFarmingSeeds, refreshCookingFoods, refreshSeasonal };
