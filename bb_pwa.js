// Leo and Zoe's Brain Brawler: installed-app (PWA) helpers used by the Flutter app.
//
//  bbPwa   - service worker registration and safe, user-timed updates
//  bbVault - optional encrypted storage of the GitHub token (IndexedDB + WebCrypto)
//  bbAudio - all sound (effects, piano notes, music) through one Web Audio context,
//            unlocked on the first touch, paused while the app is hidden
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

  // Browser APIs that can hang on a bad connection or a buggy browser are
  // given a time limit, so nothing waits for ever.
  function withLimit(promise, ms, what) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error(what + ' took longer than ' + ms / 1000 + ' s')); }, ms);
      promise.then(
        function (v) { clearTimeout(timer); resolve(v); },
        function (e) { clearTimeout(timer); reject(e); }
      );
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
      // The first install just caches the app for offline use: it is an
      // update only if another version was already running (checked now:
      // by the time it is "installed" the first worker may have taken control).
      var isUpdate = !!navigator.serviceWorker.controller;
      if (isUpdate) emit({ status: 'downloading' });
      worker.addEventListener('statechange', function () {
        if (worker.state === 'installed') {
          emit({ status: isUpdate && reg.waiting === worker ? 'ready' : 'current' });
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
    // reload once the new worker controls the page. On the very first visit
    // the first worker also takes control of the page: that is not an
    // update, and reloading then would restart the app under the child's
    // fingers, so it is ignored.
    var hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController) { hadController = true; return; }
      if (reloading) return;
      reloading = true;
      location.reload();
    });
    // updateViaCache 'none': the browser always asks the server for sw.js,
    // so devices cannot get stuck on an old version through HTTP caching.
    // register() can stay pending for ever in an installed app window that
    // is already controlled (seen in Chrome): after 10 s, use the existing
    // registration instead, so update checks still work.
    return withLimit(navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }), 10000, 'service worker registration')
      .catch(function (e) {
        try { console.warn('[Brain Brawler update] ' + String((e && e.message) || e) + '; using the existing registration'); } catch (x) { /* no console */ }
        return withLimit(navigator.serviceWorker.getRegistration(), 5000, 'service worker lookup').then(function (reg) {
          if (!reg) throw e;
          return reg;
        });
      })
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
    return withLimit(fetch('version.json?t=' + Date.now(), { cache: 'no-store' }), 15000, 'version check')
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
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
        // The update server could not be reached. (navigator.onLine is not
        // trusted: on Android it often says "online" on a dead connection.)
        if (!online) {
          if (state.status !== 'ready') emit({ status: 'offline' });
          return JSON.stringify(state);
        }
        return withLimit(reg.update(), 30000, 'update download start').then(
          function () {
            if (reg.waiting && navigator.serviceWorker.controller) emit({ status: 'ready' });
            else if (reg.installing) emit({ status: navigator.serviceWorker.controller ? 'downloading' : 'current' });
            else emit({ status: 'current' }); // nothing waiting: never "ready"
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
      // Never wait for ever on storage: give up after 5 s.
      var timer = setTimeout(function () { reject(new Error('IndexedDB did not open')); }, 5000);
      var req = indexedDB.open(DB, 1);
      req.onupgradeneeded = function () { req.result.createObjectStore(STORE); };
      req.onsuccess = function () { clearTimeout(timer); resolve(req.result); };
      req.onerror = function () { clearTimeout(timer); reject(req.error); };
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

  // Only the kind of error is logged, never the token.
  function vaultProblem(what, e) {
    try { console.warn('[Brain Brawler vault] ' + what + ' failed: ' + ((e && e.name) || 'error')); } catch (x) { /* no console */ }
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
        .catch(function (e) { vaultProblem('save', e); return false; });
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
        .catch(function (e) { vaultProblem('load', e); return null; });
    },
    clear: function () {
      if (!vaultAvailable) return Promise.resolve();
      return Promise.all([del('token'), del('key')]).catch(function (e) { vaultProblem('clear', e); });
    },
  };

  // ------------------------------------- sound effects, piano notes and music
  //
  // All play through one Web Audio context, never through <audio> elements:
  // in an installed app on Android an <audio> element may never finish
  // starting (its play() promise stays pending). One engine for everything.
  // Decoded buffers come from fetch(), so the service worker cache serves
  // them offline exactly like every other file.
  var ctx = null;
  var buffers = {};
  var loading = {};
  var log = [];

  // Diagnostics: kept in memory (last 40 lines), printed to the console.
  // Only file names, states and error messages: never tokens or player data.
  function note(level, text) {
    var line = new Date().toISOString().slice(11, 19) + ' ' + text;
    log.push(line);
    if (log.length > 40) log.shift();
    var out = level === 'warn' ? console.warn : console.info;
    try { out.call(console, '[Brain Brawler audio] ' + text); } catch (e) { /* no console */ }
  }
  function errorText(e) { return String((e && (e.name ? e.name + ': ' : '') + (e.message || '')) || e); }
  function fileName(url) { return String(url).split('?')[0].split('/').pop(); }

  function audioContext() {
    if (ctx) return ctx;
    var C = window.AudioContext;
    if (!C) { note('warn', 'Web Audio is not available in this browser'); return null; }
    try {
      ctx = new C();
      note('info', 'audio context created (' + ctx.state + ')');
      ctx.onstatechange = function () {
        note('info', 'audio context ' + ctx.state);
        if (ctx.state === 'running') musicUpdate();
      };
    } catch (e) {
      note('warn', 'audio context could not be created: ' + errorText(e));
      ctx = null;
    }
    return ctx;
  }

  function resume(why) {
    var c = audioContext();
    if (!c || c.state === 'running' || !c.resume || document.hidden) return;
    c.resume().then(musicUpdate, function (e) { note('warn', 'audio context resume (' + why + ') failed: ' + errorText(e)); });
  }

  // Browsers only allow sound after a touch, click or key press: resume the
  // audio context on every one while it is not running (the first touch, and
  // again after Android interrupted or suspended it).
  function unlock(event) {
    var c = audioContext();
    if (!c || c.state === 'running') return;
    resume(event.type);
  }
  ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'mousedown', 'keydown'].forEach(function (ev) {
    window.addEventListener(ev, unlock, { capture: true, passive: true });
  });

  function fetchBuffer(url) {
    var c = audioContext();
    if (!c) return Promise.reject(new Error('no Web Audio'));
    return fetch(url)
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.arrayBuffer();
      })
      .then(function (data) { return c.decodeAudioData(data); });
  }

  // Sound effects and piano notes: decoded once, kept by name.
  var urls = {};
  var voices = {};
  function load(name, url) {
    urls[name] = url;
    if (buffers[name]) return Promise.resolve(buffers[name]);
    if (loading[name]) return loading[name];
    loading[name] = fetchBuffer(url)
      .then(function (buf) { buffers[name] = buf; delete loading[name]; return buf; })
      .catch(function (e) {
        delete loading[name];
        note('warn', 'sound ' + fileName(url) + ' failed to load: ' + errorText(e));
        return null;
      });
    return loading[name];
  }

  function sound(name, volume, maxVoices) {
    var c = audioContext();
    if (!c) return;
    if (c.state !== 'running') {
      resume('sound');
      // Not during a touch: the sound would only come out (late) once sound
      // is allowed, so skip it. During a touch it starts a moment later.
      var touching = navigator.userActivation ? navigator.userActivation.isActive : true;
      if (!touching) return;
    }
    var buf = buffers[name];
    if (!buf) { if (urls[name]) load(name, urls[name]); return; }
    try {
      var playing = voices[name] || (voices[name] = []);
      // Too many copies at once (rapid taps): the oldest one makes way.
      while (playing.length >= Math.max(1, maxVoices || 4)) {
        var old = playing.shift();
        try { old.stop(0); } catch (e) { /* already ended */ }
      }
      var src = c.createBufferSource();
      src.buffer = buf;
      var gain = c.createGain();
      gain.gain.value = volume;
      src.connect(gain);
      gain.connect(c.destination);
      src.onended = function () {
        var i = playing.indexOf(src);
        if (i >= 0) playing.splice(i, 1);
        try { gain.disconnect(); } catch (e) { /* ignore */ }
      };
      src.start(0);
      playing.push(src);
    } catch (e) {
      note('warn', 'sound ' + name + ' failed: ' + errorText(e));
    }
  }

  // --- background music: one looping track at a time, made of stems that
  // play in sample-exact sync: stem 0 is the base mix, stems 1 and 2 are
  // intensity layers faded in and out by musicLevel() without restarting.
  // Each file carries `pad` seconds of wrapped audio at both ends, so the
  // loop runs from pad to (duration - pad) with no click at the seam.
  var music = {
    key: null, urls: [], pad: 0, volume: 1, level: 0, wanted: false, paused: false,
    buffers: [], sources: [], gains: [], master: null,
    startedAt: 0, startPos: 0, pos: 0, starts: 0, error: null, waitingLogged: false,
  };
  var musicBuffers = {}; // url -> decoded buffer (current and previous track only)
  var musicLoading = {}; // url -> promise
  var previousUrls = [];

  function loopLength() {
    var b = music.buffers[0];
    return b ? Math.max(0.05, b.duration - 2 * music.pad) : 0;
  }

  function musicState() {
    if (!music.wanted) return 'stopped';
    if (music.paused) return 'paused';
    if (music.sources[0]) return 'playing';
    if (music.error) return 'error';
    if (!music.buffers[0]) return 'loading';
    if (document.hidden) return 'paused';
    return 'waiting-for-touch';
  }

  // Loop position (seconds after loopStart) at context time `when`.
  function positionAt(when) {
    var len = loopLength();
    if (!len) return 0;
    var p = (music.startPos + when - music.startedAt) % len;
    return p < 0 ? p + len : p;
  }

  function stopSources() {
    var c = ctx;
    if (!music.sources.some(Boolean)) return;
    if (c && music.sources[0]) music.pos = positionAt(c.currentTime);
    music.sources.forEach(function (src) {
      if (!src) return;
      try { src.stop(0); } catch (e) { /* already stopped */ }
      try { src.disconnect(); } catch (e) { /* ignore */ }
    });
    music.sources = [];
  }

  function layerTarget(i) {
    return i === 0 || music.level >= i ? 1 : 0;
  }

  // Starts stem i at context time `when`, at the loop position for that time.
  function startStem(c, i, when) {
    var buf = music.buffers[i];
    if (!buf || music.sources[i]) return;
    if (!music.master) {
      music.master = c.createGain();
      music.master.connect(c.destination);
    }
    if (!music.gains[i]) {
      music.gains[i] = c.createGain();
      music.gains[i].connect(music.master);
    }
    var g = music.gains[i].gain;
    if (g.cancelScheduledValues) g.cancelScheduledValues(0);
    g.value = layerTarget(i);
    var src = c.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.loopStart = music.pad;
    src.loopEnd = Math.max(music.pad + 0.05, buf.duration - music.pad);
    src.connect(music.gains[i]);
    src.start(when, music.pad + positionAt(when));
    music.sources[i] = src;
  }

  // Starts the wanted track when everything it needs is there; called again
  // whenever something changes (a stem loaded, unlocked, visible, resumed).
  function musicUpdate() {
    var c = ctx;
    if (!music.wanted || music.paused || document.hidden) { stopSources(); return; }
    if (!music.buffers[0] || !c) return;
    if (c.state !== 'running') {
      if (!music.waitingLogged) note('info', 'music ' + fileName(music.key) + ' is ready; waiting for the browser to allow sound (a tap)');
      music.waitingLogged = true;
      return;
    }
    try {
      if (!music.sources[0]) {
        var when = c.currentTime + 0.02;
        music.startedAt = when;
        music.startPos = music.pos;
        for (var i = 0; i < music.buffers.length; i++) startStem(c, i, when);
        music.master.gain.value = music.volume;
        music.starts++;
        music.error = null;
        music.waitingLogged = false;
        note('info', 'music ' + fileName(music.key) + ' playing (' + music.buffers.filter(Boolean).length + ' stems)');
      } else {
        // A layer that finished loading joins in step with the others.
        for (var j = 1; j < music.buffers.length; j++) {
          if (music.buffers[j] && !music.sources[j]) startStem(c, j, c.currentTime + 0.05);
        }
      }
    } catch (e) {
      music.error = errorText(e);
      note('warn', 'music ' + fileName(music.key) + ' could not start: ' + music.error);
    }
  }

  function loadStem(url) {
    if (musicBuffers[url]) return Promise.resolve(musicBuffers[url]);
    if (!musicLoading[url]) {
      musicLoading[url] = fetchBuffer(url).then(
        function (buf) { delete musicLoading[url]; musicBuffers[url] = buf; return buf; },
        function (e) { delete musicLoading[url]; throw e; }
      );
    }
    return musicLoading[url];
  }

  // Decoded music is large: keep only this track and the previous one.
  function forgetOtherTracks(keep) {
    Object.keys(musicBuffers).forEach(function (u) {
      if (keep.indexOf(u) < 0) delete musicBuffers[u];
    });
  }

  // urlList: 'base|layer1|layer2'. The same track again only changes the
  // volume (and level); a new track starts from its beginning.
  function musicPlay(urlList, volume, pad, level) {
    var urls = String(urlList).split('|').filter(Boolean);
    music.wanted = true;
    music.paused = false;
    music.volume = volume;
    if (music.master) music.master.gain.value = volume;
    if (typeof level === 'number') musicLevel(level);
    if (music.key === urls[0]) {
      resume('music');
      musicUpdate();
      return;
    }
    stopSources();
    if (music.urls.length) previousUrls = music.urls;
    forgetOtherTracks(urls.concat(previousUrls));
    music.key = urls[0];
    music.urls = urls;
    music.pad = Number(pad) || 0;
    music.pos = 0;
    music.error = null;
    music.buffers = urls.map(function (u) { return musicBuffers[u] || null; });
    if (!music.buffers[0]) note('info', 'music ' + fileName(urls[0]) + ' loading');
    resume('music');
    var key = music.key;
    // The base mix first (the music can start with it), then the layers.
    loadStem(urls[0]).then(
      function (buf) {
        if (music.key !== key) return;
        music.buffers[0] = buf;
        musicUpdate();
        urls.slice(1).forEach(function (u, k) {
          loadStem(u).then(
            function (b) {
              if (music.key !== key) return;
              music.buffers[k + 1] = b;
              musicUpdate();
            },
            function (e) { note('warn', 'music layer ' + fileName(u) + ' could not load: ' + errorText(e)); }
          );
        });
      },
      function (e) {
        if (music.key !== key) return;
        music.error = 'could not load ' + fileName(key) + ': ' + errorText(e);
        note('warn', 'music ' + music.error);
      }
    );
  }

  // Intensity 0, 1 or 2: how many layers play over the base mix. Layers
  // swell in or fade out over about a second; the track never restarts.
  function musicLevel(level) {
    level = Math.max(0, Math.min(2, Math.round(Number(level) || 0)));
    if (level === music.level) return;
    var up = level > music.level;
    music.level = level;
    var c = ctx;
    music.gains.forEach(function (g, i) {
      if (!g || i === 0) return;
      try {
        g.gain.cancelScheduledValues(c.currentTime);
        g.gain.setValueAtTime(g.gain.value, c.currentTime);
        g.gain.setTargetAtTime(layerTarget(i), c.currentTime, up ? 0.25 : 0.6);
      } catch (e) {
        g.gain.value = layerTarget(i);
      }
    });
  }

  // The app is hidden (home button, app switcher, screen off): stop the
  // music and let the device sleep; carry on where it was on return.
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      stopSources();
      if (ctx && ctx.state === 'running' && ctx.suspend) ctx.suspend().catch(function () {});
      note('info', 'app hidden: sound paused');
    } else {
      note('info', 'app visible again');
      resume('visible');
      musicUpdate();
    }
  });
  window.addEventListener('pageshow', function () { resume('pageshow'); musicUpdate(); });

  window.bbAudio = {
    /** Number of decoded sounds whose name starts with prefix (all if none). */
    loaded: function (prefix) {
      return Object.keys(buffers).filter(function (k) { return !prefix || k.indexOf(prefix) === 0; }).length;
    },
    load: function (name, url) { load(name, url); },
    sound: sound,
    /** musicPlay('base|layer1|layer2', volume, padSeconds, level) */
    musicPlay: musicPlay,
    musicLevel: musicLevel,
    musicStop: function () {
      if (music.wanted) note('info', 'music stopped');
      music.wanted = false;
      music.paused = false;
      stopSources();
      music.pos = 0;
    },
    musicPause: function () {
      if (!music.wanted || music.paused) return;
      music.paused = true;
      stopSources();
      note('info', 'music paused');
    },
    musicResume: function () {
      if (!music.wanted || !music.paused) return;
      music.paused = false;
      resume('music');
      musicUpdate();
    },
    /** JSON: audio context state, music state and the recent audio log. */
    diagnostics: function () {
      return JSON.stringify({
        context: ctx ? ctx.state : 'not created',
        sounds: Object.keys(buffers).length,
        music: musicState(),
        track: music.key ? fileName(music.key) : null,
        level: music.level,
        layers: music.sources.filter(Boolean).length,
        stems: music.buffers.filter(Boolean).length,
        loop: Math.round(loopLength() * 1000) / 1000,
        position: ctx && music.sources[0] ? Math.round(positionAt(ctx.currentTime) * 1000) / 1000 : music.pos,
        starts: music.starts,
        error: music.error,
        log: log.slice(),
      });
    },
  };
})();
