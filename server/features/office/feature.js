const { defineFeature } = require('../../core/framework/feature-registry');

module.exports = defineFeature({
  name: 'office',
  order: 80,
  maintenanceProtected: true,
  mounts: [
    { path: '/', router: require('./spreadsheet.routes') }
  ]
});
