const { defineFeature } = require('../../core/framework/feature-registry');

module.exports = defineFeature({
  name: 'admin',
  order: 30,
  maintenanceProtected: false,
  mounts: [
    { path: '/admin', router: require('./routes/index') }
  ],
  matchLayout(reqPath) {
    if (reqPath.startsWith('/admin')) return 'admin/layout';
    return undefined;
  },
  onStart({ getDb }) {
    const db = getDb();
    if (!db) return;
    const { initScheduledBackup } = require('./routes/maintenance');
    initScheduledBackup(db);
  }
});
