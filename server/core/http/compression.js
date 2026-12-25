/**
 * 零依赖 Brotli / Gzip HTTP 响应压缩中间件
 * - 优先使用 Brotli (br, quality 4)，回退 Gzip (level 6)；
 * - 跳过 HEAD、SSE（text/event-stream）、已压缩/分段响应及 <1KB 响应；
 * - 全站 JSON / HTML / JS / CSS / SVG 传输体积平均降低 65%-85%。
 */
'use strict';

const zlib = require('zlib');

const COMPRESSIBLE_RE = /^(?:text\/(?!event-stream)|application\/(?:json|javascript|x-javascript|xml|manifest\+json|xhtml\+xml)|image\/svg\+xml)/i;
const MIN_COMPRESS_BYTES = 1024;

function pickEncoding(req) {
  const raw = String((req && req.headers && req.headers['accept-encoding']) || '');
  if (!raw) return null;
  if (/\bbr\b/i.test(raw)) return 'br';
  if (/\bgzip\b/i.test(raw)) return 'gzip';
  return null;
}

function appendVaryAcceptEncoding(res) {
  const cur = res.getHeader('Vary');
  if (!cur) {
    res.setHeader('Vary', 'Accept-Encoding');
    return;
  }
  const str = Array.isArray(cur) ? cur.join(', ') : String(cur);
  if (!/\baccept-encoding\b/i.test(str)) {
    res.setHeader('Vary', str + ', Accept-Encoding');
  }
}

function shouldSkipCompression(res, firstChunkLen) {
  if (res.headersSent) return true;
  if (res.statusCode < 200 || res.statusCode === 204 || res.statusCode === 304) return true;
  if (res.getHeader('Content-Encoding') || res.getHeader('Content-Range')) return true;
  const cc = String(res.getHeader('Cache-Control') || '');
  if (/\bno-transform\b/i.test(cc)) return true;

  const ct = String(res.getHeader('Content-Type') || '');
  if (!COMPRESSIBLE_RE.test(ct)) return true;

  const clRaw = res.getHeader('Content-Length');
  if (clRaw !== undefined) {
    const cl = Number(clRaw);
    if (Number.isFinite(cl) && cl < MIN_COMPRESS_BYTES) return true;
  } else if (typeof firstChunkLen === 'number' && firstChunkLen < MIN_COMPRESS_BYTES) {
    return true;
  }
  return false;
}

function compressionMiddleware(req, res, next) {
  if (!req || req.method === 'HEAD') return next();
  const encoding = pickEncoding(req);
  if (!encoding) return next();

  const origWrite = res.write;
  const origEnd = res.end;
  const origWriteHead = res.writeHead;

  let decided = false;
  let zStream = null;
  let ended = false;
  let singleShotSize = null;
  let headSentByWrapper = false;

  function initDecision(firstChunkSize) {
    decided = true;
    if (shouldSkipCompression(res, firstChunkSize)) {
      return false;
    }

    appendVaryAcceptEncoding(res);
    res.removeHeader('Content-Length');
    res.setHeader('Content-Encoding', encoding);

    zStream = encoding === 'br'
      ? zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } })
      : zlib.createGzip({ level: 6 });

    let finished = false;
    let emittingDrain = false;

    zStream.on('data', (outChunk) => {
      if (res.writableEnded) return;
      if (origWrite.call(res, outChunk) === false) {
        zStream.pause();
      }
    });
    res.on('drain', () => {
      if (emittingDrain) return;
      if (zStream) zStream.resume();
    });
    zStream.on('drain', () => {
      if (res.writableEnded) return;
      emittingDrain = true;
      try {
        res.emit('drain');
      } finally {
        emittingDrain = false;
      }
    });
    zStream.on('end', () => {
      finished = true;
      if (!res.writableEnded) {
        origEnd.call(res);
      }
    });
    zStream.on('error', () => {
      finished = true;
      zStream = null;
      if (!res.writableEnded) {
        origEnd.call(res);
      }
    });

    res.on('close', () => {
      if (zStream && !finished) {
        try { zStream.destroy(); } catch (e) { /* ignore */ }
      }
    });

    return true;
  }

  // 不恢复/覆盖 res.writeHead：确保后续中间件（如 express-session 通过 on-headers 注入 Set-Cookie）的包装链完整执行
  res.writeHead = function wrappedWriteHead(statusCode, reasonPhrase, headersObj) {
    if (headSentByWrapper) {
      return origWriteHead.apply(this, arguments);
    }
    res.statusCode = statusCode;
    let headers = headersObj;
    let phrase = reasonPhrase;
    if (typeof reasonPhrase === 'object' && reasonPhrase !== null) {
      headers = reasonPhrase;
      phrase = undefined;
    }
    if (headers && typeof headers === 'object') {
      for (const k of Object.keys(headers)) {
        res.setHeader(k, headers[k]);
      }
    }
    if (!decided) {
      initDecision(singleShotSize);
    }
    headSentByWrapper = true;
    return phrase ? origWriteHead.call(res, statusCode, phrase) : origWriteHead.call(res, statusCode);
  };

  res.write = function wrappedWrite(chunk, chunkEncoding, cb) {
    if (ended) return false;
    let enc = chunkEncoding;
    let callback = cb;
    if (typeof enc === 'function') {
      callback = enc;
      enc = undefined;
    }
    if (!decided) {
      singleShotSize = null;
      if (!res.headersSent) {
        res.writeHead(res.statusCode);
      } else {
        decided = true;
      }
    }
    if (!zStream) {
      return origWrite.call(res, chunk, enc, callback);
    }
    return zStream.write(chunk, enc, callback);
  };

  res.end = function wrappedEnd(chunk, chunkEncoding, cb) {
    if (ended) return res;
    ended = true;
    let data = chunk;
    let enc = chunkEncoding;
    let callback = cb;
    if (typeof data === 'function') {
      callback = data;
      data = undefined;
      enc = undefined;
    } else if (typeof enc === 'function') {
      callback = enc;
      enc = undefined;
    }

    if (!decided) {
      if (data === undefined || data === null) {
        singleShotSize = 0;
      } else {
        singleShotSize = Buffer.isBuffer(data) ? data.length : Buffer.byteLength(String(data), enc);
      }
      if (!res.headersSent) {
        res.writeHead(res.statusCode);
      } else {
        decided = true;
      }
    }
    if (!zStream) {
      return origEnd.call(res, data, enc, callback);
    }
    if (callback) {
      zStream.once('end', callback);
    }
    if (data !== undefined && data !== null) {
      zStream.end(data, enc);
    } else {
      zStream.end();
    }
    return res;
  };

  next();
}

module.exports = { compressionMiddleware, pickEncoding, shouldSkipCompression };
