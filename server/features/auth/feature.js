const { defineFeature } = require('../../core/framework/feature-registry');

module.exports = defineFeature({
  name: 'auth',
  order: 10,
  maintenanceProtected: false,
  mounts: [
    { path: '/security/challenge', router: require('./security-challenge.routes'), limiter: false },
    { path: '/setup', router: require('./setup.routes'), limiter: false },
    { path: '/auth', router: require('./auth.routes') },
    { path: '/', router: require('./account.routes') }
  ],
  matchLayout(reqPath) {
    if (reqPath.startsWith('/setup')) return false;
    if (reqPath.startsWith('/auth/') && !reqPath.startsWith('/auth/delete-account')) return false;
    return undefined;
  }
});
