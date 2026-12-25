/**
 * Core 功能模块声明与自动装配框架
 * 让每个业务域通过 defineFeature() 声明路径、布局、中间件与生命周期钩子，
 * 实现"底层依赖 — 功能代码 — 外围接入"三层解耦，后续新增功能无需修改核心启动壳。
 */
const fs = require('fs');
const path = require('path');

function defineFeature(manifest) {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('defineFeature requires a manifest object');
  }
  const name = String(manifest.name || '').trim();
  if (!name) {
    throw new Error('Feature manifest must specify a non-empty name');
  }
  return {
    name,
    order: Number.isFinite(manifest.order) ? manifest.order : 100,
    mountPath: manifest.mountPath || '/',
    mounts: Array.isArray(manifest.mounts) ? manifest.mounts : null,
    layout: manifest.layout !== undefined ? manifest.layout : undefined,
    matchLayout: typeof manifest.matchLayout === 'function' ? manifest.matchLayout : null,
    maintenanceProtected: manifest.maintenanceProtected !== false,
    useGlobalLimiter: manifest.useGlobalLimiter !== false,
    router: manifest.router || null,
    onStart: typeof manifest.onStart === 'function' ? manifest.onStart : null,
    onStop: typeof manifest.onStop === 'function' ? manifest.onStop : null
  };
}

class FeatureRegistry {
  constructor() {
    this.features = [];
  }

  register(feature) {
    const normalized = defineFeature(feature);
    if (this.features.some(f => f.name === normalized.name)) {
      throw new Error(`Duplicate feature registered: ${normalized.name}`);
    }
    this.features.push(normalized);
    this.features.sort((a, b) => a.order - b.order);
    return normalized;
  }

  loadFromDir(featuresDir) {
    if (!fs.existsSync(featuresDir)) return this.features;
    const entries = fs.readdirSync(featuresDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const manifestPath = path.join(featuresDir, entry.name, 'feature.js');
      if (!fs.existsSync(manifestPath)) continue;
      const loaded = require(manifestPath);
      const list = Array.isArray(loaded) ? loaded : [loaded];
      for (const item of list) {
        this.register(item);
      }
    }
    return this.features;
  }

  resolveLayout(reqPath, defaultLayout = 'frontend/layout') {
    for (const feat of this.features) {
      if (feat.matchLayout) {
        const matched = feat.matchLayout(reqPath);
        if (matched !== undefined) return matched;
      }
    }
    return defaultLayout;
  }

  mountBeforeMaintenance(app, globalLimiter) {
    for (const feat of this.features) {
      if (feat.maintenanceProtected) continue;
      this._mountFeature(app, feat, globalLimiter);
    }
  }

  mountAfterMaintenance(app, globalLimiter) {
    for (const feat of this.features) {
      if (!feat.maintenanceProtected) continue;
      this._mountFeature(app, feat, globalLimiter);
    }
  }

  _mountFeature(app, feat, globalLimiter) {
    const mounts = feat.mounts || (feat.router ? [{ path: feat.mountPath, router: feat.router, limiter: feat.useGlobalLimiter }] : []);
    for (const m of mounts) {
      if (!m || !m.router) continue;
      const handlers = [];
      if (m.limiter !== false && globalLimiter) handlers.push(globalLimiter);
      if (Array.isArray(m.middlewares)) handlers.push(...m.middlewares);
      handlers.push(m.router);
      app.use(m.path || '/', ...handlers);
    }
  }

  async startAll(ctx) {
    for (const feat of this.features) {
      if (feat.onStart) {
        await feat.onStart(ctx);
      }
    }
  }

  async stopAll(ctx) {
    for (const feat of [...this.features].reverse()) {
      if (feat.onStop) {
        try {
          await feat.onStop(ctx);
        } catch (err) {
          console.error(`[feature-registry] onStop failed for ${feat.name}:`, err.message);
        }
      }
    }
  }
}

module.exports = {
  defineFeature,
  FeatureRegistry
};
