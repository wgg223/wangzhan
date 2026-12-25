const { defineFeature } = require('../../core/framework/feature-registry');
const { sweepExpiredPermissions } = require('./permission-flow');

let permSweepTimer = null;

module.exports = defineFeature({
  name: 'permissions',
  order: 20,
  maintenanceProtected: false,
  mounts: [
    { path: '/', router: require('./permission-applications.routes') }
  ],
  onStart({ getDb }) {
    const db = getDb();
    if (!db) return;
    sweepExpiredPermissions(db);
    permSweepTimer = setInterval(() => {
      try {
        const currentDb = getDb();
        if (currentDb) sweepExpiredPermissions(currentDb);
      } catch (err) {
        console.error('[permissions] Expiry sweep failed:', err.message);
      }
    }, 60 * 1000);
    if (permSweepTimer.unref) permSweepTimer.unref();
  },
  onStop() {
    if (permSweepTimer) {
      clearInterval(permSweepTimer);
      permSweepTimer = null;
    }
  }
});
