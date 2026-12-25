const { defineFeature } = require('../../core/framework/feature-registry');

module.exports = defineFeature({
  name: 'community',
  order: 90,
  maintenanceProtected: true,
  mounts: [
    { path: '/api/music', router: require('./music.routes') },
    { path: '/', router: require('./community.routes') },
    { path: '/', router: require('./private-message.routes') }
  ],
  matchLayout(reqPath) {
    if (reqPath.match(/^\/chat\/\d+$/)) return false;
    return undefined;
  }
});
