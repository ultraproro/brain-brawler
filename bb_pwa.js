// Leo and Zoe's Brain Brawler: installed-app (PWA) helpers used by the Flutter app.
//
//  bbPwa   - service worker registration and safe, user-timed updates
//  bbVault - optional encrypted storage of the GitHub token (IndexedDB + WebCrypto)
//  bbAudio - low-latency piano notes (Web Audio) and the first-touch audio unlock
//
// No secrets live in this file or anywhere in the web build.
(function () {
  'use strict';

  // ------------------------------------------------------------- updates
  var listeners = [];
  var state = { status: 'unsupported', latest: null, error: null };
  var registration = null;
  var reloading = false;

  function emit(patch) {
    for (var k in patch) state[k] = patch[k];
    var json = JSON.stringify(state);
    listeners.forEach(function (fn) {
      try { fn(json); } catch (e) { /* listener errors never break the page */ }
    });
  }

  function secure() {
    return location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  }

  function watch(reg) {
    if (reg.waiting && navigator.serviceWorker.controller) emit({ status: 'ready' });
    reg.addEventListener('updatefound', function () {
      var worker = reg.installing;
      if (!worker) return;
      // The first install just caches the app for offline use.
      if (navigator.serviceWorker.controller) emit({ status: 'downloading' });
      worker.addEventListener('statechange', function () {
        if (worker.state === 'installed') {
          emit({ status: navigator.serviceWorker.controller ? 'ready' : 'current' });
        } else if (worker.state === 'redundant' && state.status === 'downloading') {
          // A failed download leaves the current version in place; the next check retries.
          emit({ status: 'error', error: 'the download did not finish' });
        }
      });
    });
  }

  var registered = (function () {
    if (!('serviceWorker' in navigator) || !secure()) return Promise.resolve(null);
    // A new version takes over only when the app asks (between games), so
    // reload once the new worker controls the page.
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (reloading) return;
      reloading = true;
      location.reload();
    });
    // updateViaCache 'none': the browser always asks the server for sw.js,
    // so devices cannot get stuck on an old version through HTTP caching.
    return navigator.serviceWorker
      .register('sw.js', { updateViaCache: 'none' })
      .then(function (reg) {
        registration = reg;
        emit({ status: 'idle' });
        watch(reg);
        return reg;
      })
      .catch(function (e) {
        emit({ status: 'error', error: String((e && e.message) || e) });
        return null;
      });
  })();

  function latestVersion() {
    return fetch('version.json?t=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (j && j.version) emit({ latest: j.version + (j.build_number ? '+' + j.build_number : '') });
        return true;
      })
      .catch(function () { return false; });
  }

  function check() {
    return registered.then(function (reg) {
      if (!reg) return JSON.stringify(state);
      if (state.status !== 'ready') emit({ status: 'checking', error: null });
      return latestVersion().then(function (online) {
        if (!online && !navigator.onLine) {
          if (state.status !== 'ready') emit({ status: 'offline' });
          return JSON.stringify(state);
        }
        return reg.update().then(
          function () {
            if (reg.waiting && navigator.serviceWorker.controller) emit({ status: 'ready' });
            else if (reg.installing) emit({ status: navigator.serviceWorker.controller ? 'downloading' : 'current' });
            else if (state.status !== 'ready') emit({ status: 'current' });
            return JSON.stringify(state);
          },
          function () {
            if (state.status !== 'ready') emit({ status: 'offline' });
            return JSON.stringify(state);
          }
        );
      });
    });
  }

  function apply() {
    if (registration && registration.waiting) {
      registration.waiting.postMessage({ type: 'SKIP_WAITING' });
      return true;
    }
    return false;
  }

  // Last resort: forget the cached app files (never the player data in local
  // storage or the vault) and load everything again.
  function repair() {
    var jobs = [];
    if ('serviceWorker' in navigator) {
      jobs.push(navigator.serviceWorker.getRegistrations().then(function (regs) {
        return Promise.all(regs.map(function (r) { return r.unregister(); }));
      }));
    }
    if (window.caches) {
      jobs.push(caches.keys().then(function (keys) {
        return Promise.all(keys.filter(function (k) { return k.indexOf('bb-') === 0; }).map(function (k) { return caches.delete(k); }));
      }));
    }
    return Promise.all(jobs).then(function () { location.reload(); });
  }

  // Ask the browser not to evict the app's storage under storage pressure.
  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persist().catch(function () {});
  }

  window.bbPwa = {
    check: check,
    apply: apply,
    repair: repair,
    onState: function (fn) {
      listeners.push(fn);
      fn(JSON.stringify(state));
    },
  };

  // --------------------------------------------------------- token vault
  var DB = 'bb-vault';
  var STORE = 'kv';
  var vaultAvailable = !!(window.indexedDB && window.crypto && window.crypto.subtle && window.isSecureContext);

  function db() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB, 1);
      req.onupgradeneeded = function () { req.result.createObjectStore(STORE); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function tx(mode, fn) {
    return db().then(function (d) {
      return new Promise(function (resolve, reject) {
        var t = d.transaction(STORE, mode);
        var r = fn(t.objectStore(STORE));
        t.oncomplete = function () { d.close(); resolve(r && r.result); };
        t.onerror = function () { d.close(); reject(t.error); };
      });
    });
  }

  function get(k) { return tx('readonly', function (s) { return s.get(k); }); }
  function put(k, v) { return tx('readwrite', function (s) { return s.put(v, k); }); }
  function del(k) { return tx('readwrite', function (s) { return s.delete(k); }); }

  // A non-extractable AES-GCM key: scripts can use it but can never read it,
  // and the token is never stored in plain text.
  function key() {
    return get('key').then(function (k) {
      if (k) return k;
      return crypto.subtle
        .generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
        .then(function (nk) { return put('key', nk).then(function () { return nk; }); });
    });
  }

  window.bbVault = {
    available: vaultAvailable,
    save: function (text) {
      if (!vaultAvailable) return Promise.resolve(false);
      return key()
        .then(function (k) {
          var iv = crypto.getRandomValues(new Uint8Array(12));
          return crypto.subtle
            .encrypt({ name: 'AES-GCM', iv: iv }, k, new TextEncoder().encode(text))
            .then(function (ct) { return put('token', { iv: iv, ct: ct }); });
        })
        .then(function () { return true; })
        .catch(function () { return false; });
    },
    load: function () {
      if (!vaultAvailable) return Promise.resolve(null);
      return Promise.all([get('token'), get('key')])
        .then(function (r) {
          var t = r[0], k = r[1];
          if (!t || !k) return null;
          return crypto.subtle
            .decrypt({ name: 'AES-GCM', iv: t.iv }, k, t.ct)
            .then(function (pt) { return new TextDecoder().decode(pt); });
        })
        .catch(function () { return null; });
    },
    clear: function () {
      if (!vaultAvailable) return Promise.resolve();
      return Promise.all([del('token'), del('key')]).catch(function () {});
    },
  };

  // --------------------------------------------------------- piano audio
  var ctx = null;
  var buffers = {};
  var loading = {};

  function audioContext() {
    if (ctx) return ctx;
    var C = window.AudioContext || window.webkitAudioContext;
    if (!C) return null;
    try { ctx = new C(); } catch (e) { ctx = null; }
    return ctx;
  }

  // Browsers only allow sound after the first touch or click: resume the
  // audio context then (and play a silent sound, which iOS needs).
  function unlock() {
    var c = audioContext();
    if (!c) return;
    if (c.state !== 'running' && c.resume) c.resume().catch(function () {});
    try {
      var b = c.createBuffer(1, 1, 22050);
      var src = c.createBufferSource();
      src.buffer = b;
      src.connect(c.destination);
      src.start(0);
    } catch (e) { /* ignore */ }
  }
  ['pointerdown', 'touchend', 'keydown'].forEach(function (ev) {
    window.addEventListener(ev, unlock, { capture: true, passive: true });
  });

  function load(midi, url) {
    if (buffers[midi] || loading[midi]) return loading[midi] || Promise.resolve(buffers[midi]);
    var c = audioContext();
    if (!c) return Promise.resolve(null);
    loading[midi] = fetch(url)
      .then(function (r) { return r.arrayBuffer(); })
      .then(function (data) {
        return new Promise(function (resolve, reject) {
          // Callback form for older Safari.
          c.decodeAudioData(data, resolve, reject);
        });
      })
      .then(function (buf) { buffers[midi] = buf; delete loading[midi]; return buf; })
      .catch(function () { delete loading[midi]; return null; });
    return loading[midi];
  }

  window.bbAudio = {
    /** Number of decoded piano notes (used by tool/pwa_browser_check.mjs). */
    loaded: function () { return Object.keys(buffers).length; },
    preload: function (firstMidi, urls) {
      for (var i = 0; i < urls.length; i++) load(firstMidi + i, urls[i]);
    },
    play: function (midi, url, volume) {
      var c = audioContext();
      if (!c) return;
      if (c.state !== 'running' && c.resume) c.resume().catch(function () {});
      var buf = buffers[midi];
      if (!buf) { load(midi, url); return; }
      var src = c.createBufferSource();
      src.buffer = buf;
      var gain = c.createGain();
      gain.gain.value = volume;
      src.connect(gain);
      gain.connect(c.destination);
      src.start(0);
    },
  };
})();
