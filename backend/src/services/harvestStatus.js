// The one harvest-status shape, shared by every background harvest (#857;
// the seasonal refresh read established it in #835): the latest run's
// lifecycle only, with the last success's figures under `last_success`. A
// client can never read a failed or running run as having produced the
// previous success's counters.
//
// One harvest owns harvest_meta rows under its prefix:
//   <prefix>_status        the latest run: idle (never run), running, done, error
//   <prefix>_failed_at     when the latest run failed
//   <prefix>_last_harvest  the last success's stamp
//   <prefix>_last_success  the last success in full: JSON { status,
//                          harvested_at, ...counters }, written only by a
//                          successful run
//   <prefix>_<progress>    the running run's live figures
//
// The snapshot is why last_success is the last *success*: a failed run may
// overwrite live counter keys mid-run, and it can never reach a snapshot
// written before it. A database from before the snapshot falls back to the
// flat counter keys beside <prefix>_last_harvest.

function setMeta(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO harvest_meta (key, value) VALUES (?, ?)').run(key, String(value));
}

function deleteMeta(db, key) {
  db.prepare('DELETE FROM harvest_meta WHERE key = ?').run(key);
}

function getMetaValue(db, key) {
  const row = db.prepare('SELECT value FROM harvest_meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

function getMetaInt(db, key) {
  const parsed = Number(getMetaValue(db, key));
  return Number.isFinite(parsed) ? parsed : 0;
}

// A counter map's leaves are harvest_meta keys, read back nested the same way:
// { imported: 'shops_imported', progress: { drops: 'drops_progress' } }.
function readCounters(db, spec) {
  const out = {};
  for (const [name, entry] of Object.entries(spec || {})) {
    out[name] = typeof entry === 'string' ? getMetaInt(db, entry) : readCounters(db, entry);
  }
  return out;
}

function resetCounters(db, spec) {
  for (const entry of Object.values(spec || {})) {
    if (typeof entry === 'string') setMeta(db, entry, 0);
    else resetCounters(db, entry);
  }
}

// A new run owns the lifecycle: mark it running and drop the previous
// failure's stamp (a run that dies mid-way then reads error with no
// failed_at, never an older failure's time). Live progress starts from zero.
// One transaction, like the finish below: a crash partway leaves the previous
// failure's whole record instead of a dead run's 'running' beside an older
// failure's stamp (#936).
function beginHarvest(db, config) {
  db.transaction(() => {
    setMeta(db, `${config.prefix}_status`, 'running');
    deleteMeta(db, `${config.prefix}_failed_at`);
    resetCounters(db, config.progress);
  })();
}

// The run failed: record the error and its own stamp, in one transaction - a
// crash between separate writes left 'error' recorded beside no failed_at
// (#936). The last success's snapshot is untouched - it is served only under
// last_success.
function failHarvest(db, config) {
  db.transaction(() => {
    setMeta(db, `${config.prefix}_status`, 'error');
    setMeta(db, `${config.prefix}_failed_at`, new Date().toISOString());
  })();
}

// The run succeeded: its counters are final now, so snapshot them whole with
// its stamp - the one record last_success is read from - then close the
// lifecycle. `harvestedAt` lets a caller reuse the stamp of its own write.
// One transaction: stamp, snapshot and closing status commit together, so a
// crash mid-finish leaves the previous success whole instead of a torn
// record - a fresh snapshot under a status that never closed (#902).
function finishHarvest(db, config, harvestedAt = new Date().toISOString()) {
  db.transaction(() => {
    setMeta(db, `${config.prefix}_last_harvest`, harvestedAt);
    setMeta(
      db,
      `${config.prefix}_last_success`,
      JSON.stringify({ status: 'done', harvested_at: harvestedAt, ...readCounters(db, config.counters) })
    );
    setMeta(db, `${config.prefix}_status`, 'done');
  })();
}

function readLastSuccess(db, config) {
  const raw = getMetaValue(db, `${config.prefix}_last_success`);
  if (raw) {
    try {
      const value = JSON.parse(raw);
      if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    } catch {
      // A broken snapshot falls back to the flat keys below.
    }
  }
  const harvestedAt = getMetaValue(db, `${config.prefix}_last_harvest`);
  if (!harvestedAt) return null;
  return { status: 'done', harvested_at: harvestedAt, ...readCounters(db, config.counters) };
}

// The status answer. `isRunning` is the caller's live in-process run:
// a stored 'running' without one means the process died mid-harvest and is
// reported as the error it is. `progress` is served only while running - it
// is the current run's, never a finished one's.
function readHarvestStatus(db, config, isRunning) {
  let status = getMetaValue(db, `${config.prefix}_status`) || 'idle';
  if (status === 'running' && !isRunning) status = 'error';
  if (isRunning) status = 'running';
  const hasProgress = Object.keys(config.progress || {}).length > 0;
  return {
    status,
    failed_at: status === 'error' ? getMetaValue(db, `${config.prefix}_failed_at`) || null : null,
    ...(status === 'running' && hasProgress ? { progress: readCounters(db, config.progress) } : {}),
    last_success: readLastSuccess(db, config)
  };
}

// The last success's stamp, for a staleness check: null when none has run.
function lastSuccessAt(status) {
  return status.last_success ? status.last_success.harvested_at : null;
}

module.exports = {
  beginHarvest,
  failHarvest,
  finishHarvest,
  readHarvestStatus,
  lastSuccessAt
};
