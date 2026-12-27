// Shared by the harvest-crash suites (seasonalHarvest, harvestStatus): while
// the shadow is in place, the harvest_meta write whose key is named throws -
// the process dying mid-write - and every other statement passes through
// (including the reads and the DELETEs). Returns the restore; drop it before
// asserting, so the lifecycle's own failure recording runs on the real db.
function crashMetaWrite(db, key, message = 'simulated crash mid-write') {
  const realPrepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    const statement = realPrepare(sql);
    if (sql.includes('harvest_meta')) {
      const realRun = statement.run.bind(statement);
      statement.run = (...args) => {
        if (args[0] === key) throw new Error(message);
        return realRun(...args);
      };
    }
    return statement;
  };
  return () => {
    delete db.prepare; // drop the shadow, restore the prototype method
  };
}

module.exports = { crashMetaWrite };
