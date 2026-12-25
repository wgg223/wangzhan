const { defineFeature } = require('../../core/framework/feature-registry');

module.exports = defineFeature({
  name: 'content',
  order: 70,
  maintenanceProtected: true,
  mounts: [
    { path: '/share', router: require('./share.routes') },
    { path: '/', router: require('./frontend.routes') },
    { path: '/', router: require('./content.routes') }
  ],
  matchLayout(reqPath) {
    if (reqPath.startsWith('/share')) return false;
    if (reqPath.startsWith('/novels/') && reqPath.includes('/chapter/')) return false;
    if (reqPath.startsWith('/ai-prompts')) return false;
    return undefined;
  }
});
