/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { createHash, X509Certificate } = require('node:crypto');
const BLOCKED = new Set([
  '86A1ECBA089C4A8D3BBE2734C612BA341D813E043CF9E8A862CD5C57A36BBE6B',
  'D7A7A0FB5D7E2731D771E9484EEBCDEF71D5F0C3E0A2948782BC0EEA699EF4C0',
]);
function fingerprint(pem) {
  const match =
    typeof pem === 'string' &&
    /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/.exec(pem);
  if (match) {
    const der = Buffer.from(match[1].replace(/\s+/g, ''), 'base64');
    if (der.length) return createHash('sha256').update(der).digest('hex').toUpperCase();
  }
  return new X509Certificate(pem).fingerprint256.replaceAll(':', '');
}

let nodeTrustEnforced = false;

// Node's embedded Mozilla roots are independent of the OS certificate package.
// Preserve all other default roots, including enterprise certificates. Applied
// before any sockets are opened; not a replacement for a patched Node release.
function enforceNodeTrust(tls = require('node:tls')) {
  if (
    typeof tls.getCACertificates !== 'function' ||
    typeof tls.setDefaultCACertificates !== 'function'
  ) {
    throw new Error(
      'This runtime cannot enforce certificate distrust; upgrade Node.js to 24.22.1 or later.',
    );
  }
  const roots = tls.getCACertificates('default');
  const filtered = roots.filter((pem) => !BLOCKED.has(fingerprint(pem)));
  if (filtered.length !== roots.length) tls.setDefaultCACertificates(filtered);
  nodeTrustEnforced = true;
  return { removed: roots.length - filtered.length };
}

const TLS_MODULES = new Set([
  'tls',
  'node:tls',
  'https',
  'node:https',
  'http2',
  'node:http2',
  'undici',
]);

// Defer loading node:tls and the 118+ root certificates until the first TLS,
// HTTPS, HTTP/2, or fetch call so idle processes never pay ~1.7-4.8 MiB for
// OpenSSL CA parsing while guaranteeing enforcement strictly before any socket.
function enforceNodeTrustLazily() {
  if (nodeTrustEnforced) return;
  const Module = require('node:module');
  if (Module.__cibypTlsTrustHooked) return;
  Module.__cibypTlsTrustHooked = true;
  const origLoad = Module._load;
  const origFetch = typeof globalThis.fetch === 'function' ? globalThis.fetch : null;
  let restoring = false;

  function trigger() {
    if (nodeTrustEnforced || restoring) return;
    restoring = true;
    try {
      if (Module._load === hookedLoad) Module._load = origLoad;
      if (origFetch && globalThis.fetch === hookedFetch) globalThis.fetch = origFetch;
      enforceNodeTrust();
    } finally {
      restoring = false;
    }
  }

  function hookedLoad(request, parent, isMain) {
    if (!nodeTrustEnforced && TLS_MODULES.has(request)) {
      trigger();
    }
    return origLoad.apply(this, arguments);
  }
  Module._load = hookedLoad;

  function hookedFetch() {
    trigger();
    return origFetch.apply(this, arguments);
  }
  if (origFetch) {
    try {
      Object.defineProperty(hookedFetch, 'name', { value: 'fetch' });
    } catch {
      /* ignore */
    }
    globalThis.fetch = hookedFetch;
  }
}

function containsDistrustedCertificate(certificate) {
  const seen = new Set();
  for (let cert = certificate; cert && !seen.has(cert); cert = cert.issuerCert) {
    seen.add(cert);
    if (cert.data && BLOCKED.has(fingerprint(cert.data))) return true;
  }
  return false;
}

function enforceElectronTrust(app) {
  app.on('session-created', (session) => {
    session.setCertificateVerifyProc(({ certificate, validatedCertificate }, callback) => {
      try {
        // -3 delegates all normal validation to Chromium; never grants trust.
        callback(
          containsDistrustedCertificate(validatedCertificate) ||
            containsDistrustedCertificate(certificate)
            ? -2
            : -3,
        );
      } catch {
        callback(-2);
      }
    });
  });
}

module.exports = {
  enforceNodeTrust,
  enforceNodeTrustLazily,
  containsDistrustedCertificate,
  enforceElectronTrust,
};
