const { defineFeature } = require('../../core/framework/feature-registry');

module.exports = defineFeature({
  name: 'image-share',
  order: 40,
  maintenanceProtected: true,
  mounts: [
    { path: '/image-share', router: require('./image-share.routes') }
  ],
  matchLayout(reqPath) {
    if (reqPath.startsWith('/image-share')) return false;
    return undefined;
  }
});
