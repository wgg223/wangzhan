const { defineFeature } = require('../../core/framework/feature-registry');

module.exports = defineFeature({
  name: 'ai-image',
  order: 50,
  maintenanceProtected: true,
  mounts: [
    { path: '/ai-canvas', router: require('./ai-canvas.routes') },
    { path: '/', router: require('./ai-image.routes') }
  ],
  matchLayout(reqPath) {
    if (reqPath.startsWith('/ai-canvas')) return false;
    return undefined;
  }
});
