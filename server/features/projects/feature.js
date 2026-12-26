const { defineFeature } = require('../../core/framework/feature-registry');
const { sweepDueTasks } = require('./automation.service');
const runtimeService = require('./runtime.service');
const sysRuntimeService = require('./sys-runtime.service');

let dueSweepTimer = null;

module.exports = defineFeature({
  name: 'projects',
  order: 65,
  maintenanceProtected: true,
  mounts: [
    { path: '/', router: require('./projects.routes') }
  ],
  onStart({ getDb }) {
    const db = getDb();
    if (!db) return;
    try { sweepDueTasks(db); } catch (err) {
      console.error('[projects] Initial due-task sweep failed:', err.message);
    }
    dueSweepTimer = setInterval(() => {
      try {
        const currentDb = getDb();
        if (currentDb) sweepDueTasks(currentDb);
      } catch (err) {
        console.error('[projects] Due-task sweep failed:', err.message);
      }
    }, 15 * 60 * 1000);
    if (dueSweepTimer.unref) dueSweepTimer.unref();
  },
  async onStop() {
    if (dueSweepTimer) {
      clearInterval(dueSweepTimer);
      dueSweepTimer = null;
    }
    await runtimeService.stopAllRuntimes();
    await sysRuntimeService.stopAllSysRuntimes();
  }
});
