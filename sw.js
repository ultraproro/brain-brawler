// Leo and Zoe's Brain Brawler service worker.
//
// tool/pwa_finalize.dart fills in VERSION and ASSETS after `flutter build web`.
// Each version is downloaded completely into its own cache ("bb-app-<version>")
// before it can be used, and the page keeps using one cache from start to
// finish, so files from different versions are never mixed. The new version
// takes over only when the app asks (SKIP_WAITING, sent from the main menu,
// never during a game) or when the app is next opened. Older caches are then
// deleted. Player data is in local storage and IndexedDB and is never touched.
'use strict';

const VERSION = '1.4.0+10-00830c67d81f';
const ASSETS = [
  "assets/AssetManifest.bin",
  "assets/AssetManifest.bin.json",
  "assets/FontManifest.json",
  "assets/NOTICES",
  "assets/assets/audio/combo.wav",
  "assets/assets/audio/correct.wav",
  "assets/assets/audio/count.wav",
  "assets/assets/audio/fanfare.wav",
  "assets/assets/audio/go.wav",
  "assets/assets/audio/hit.wav",
  "assets/assets/audio/hit_big.wav",
  "assets/assets/audio/music/boss_0.ogg",
  "assets/assets/audio/music/boss_1.ogg",
  "assets/assets/audio/music/boss_2.ogg",
  "assets/assets/audio/music/hoedown_0.ogg",
  "assets/assets/audio/music/hoedown_1.ogg",
  "assets/assets/audio/music/hoedown_2.ogg",
  "assets/assets/audio/music/idol_0.ogg",
  "assets/assets/audio/music/idol_1.ogg",
  "assets/assets/audio/music/idol_2.ogg",
  "assets/assets/audio/music/neon_0.ogg",
  "assets/assets/audio/music/neon_1.ogg",
  "assets/assets/audio/music/neon_2.ogg",
  "assets/assets/audio/music/rave_0.ogg",
  "assets/assets/audio/music/rave_1.ogg",
  "assets/assets/audio/music/rave_2.ogg",
  "assets/assets/audio/music/theme_0.ogg",
  "assets/assets/audio/music/theme_1.ogg",
  "assets/assets/audio/music/theme_2.ogg",
  "assets/assets/audio/ouch.wav",
  "assets/assets/audio/piano/p43.wav",
  "assets/assets/audio/piano/p44.wav",
  "assets/assets/audio/piano/p45.wav",
  "assets/assets/audio/piano/p46.wav",
  "assets/assets/audio/piano/p47.wav",
  "assets/assets/audio/piano/p48.wav",
  "assets/assets/audio/piano/p49.wav",
  "assets/assets/audio/piano/p50.wav",
  "assets/assets/audio/piano/p51.wav",
  "assets/assets/audio/piano/p52.wav",
  "assets/assets/audio/piano/p53.wav",
  "assets/assets/audio/piano/p54.wav",
  "assets/assets/audio/piano/p55.wav",
  "assets/assets/audio/piano/p56.wav",
  "assets/assets/audio/piano/p57.wav",
  "assets/assets/audio/piano/p58.wav",
  "assets/assets/audio/piano/p59.wav",
  "assets/assets/audio/piano/p60.wav",
  "assets/assets/audio/piano/p61.wav",
  "assets/assets/audio/piano/p62.wav",
  "assets/assets/audio/piano/p63.wav",
  "assets/assets/audio/piano/p64.wav",
  "assets/assets/audio/piano/p65.wav",
  "assets/assets/audio/piano/p66.wav",
  "assets/assets/audio/piano/p67.wav",
  "assets/assets/audio/piano/p68.wav",
  "assets/assets/audio/piano/p69.wav",
  "assets/assets/audio/piano/p70.wav",
  "assets/assets/audio/piano/p71.wav",
  "assets/assets/audio/piano/p72.wav",
  "assets/assets/audio/piano/p73.wav",
  "assets/assets/audio/piano/p74.wav",
  "assets/assets/audio/piano/p75.wav",
  "assets/assets/audio/piano/p76.wav",
  "assets/assets/audio/piano/p77.wav",
  "assets/assets/audio/tap.wav",
  "assets/assets/audio/time_up.wav",
  "assets/assets/audio/wrong.wav",
  "assets/assets/fonts/Bravura.otf",
  "assets/assets/fonts/Fredoka.ttf",
  "assets/assets/fonts/LuckiestGuy-Regular.ttf",
  "assets/assets/pieces/bB.svg",
  "assets/assets/pieces/bK.svg",
  "assets/assets/pieces/bN.svg",
  "assets/assets/pieces/bP.svg",
  "assets/assets/pieces/bQ.svg",
  "assets/assets/pieces/bR.svg",
  "assets/assets/pieces/wB.svg",
  "assets/assets/pieces/wK.svg",
  "assets/assets/pieces/wN.svg",
  "assets/assets/pieces/wP.svg",
  "assets/assets/pieces/wQ.svg",
  "assets/assets/pieces/wR.svg",
  "assets/fonts/MaterialIcons-Regular.otf",
  "assets/fonts/fallback/Roboto-Regular.ttf",
  "assets/packages/cupertino_icons/assets/CupertinoIcons.ttf",
  "assets/packages/material_ui/shaders/ink_sparkle.frag",
  "assets/shaders/ink_sparkle.frag",
  "assets/shaders/stretch_effect.frag",
  "bb_pwa.js",
  "canvaskit/canvaskit.js",
  "canvaskit/canvaskit.wasm",
  "canvaskit/chromium/canvaskit.js",
  "canvaskit/chromium/canvaskit.wasm",
  "favicon.png",
  "flutter.js",
  "flutter_bootstrap.js",
  "icons/Icon-192.png",
  "icons/Icon-512.png",
  "icons/Icon-maskable-192.png",
  "icons/Icon-maskable-512.png",
  "icons/apple-touch-icon.png",
  "index.html",
  "main.dart.js",
  "manifest.json"
];
const FINALIZED = VERSION.indexOf('__') !== 0;
const CACHE = 'bb-app-' + VERSION;
const RUNTIME = 'bb-runtime';

// Never cached: live version info, the worker itself, and anything that is
// not part of the app (GitHub API calls for Cloud Sync go straight to the network).
const NETWORK_ONLY = ['version.json', 'sw.js'];

function relative(url) {
  const scope = self.registration.scope;
  return url.startsWith(scope) ? url.slice(scope.length).split('?')[0].split('#')[0] : null;
}

self.addEventListener('install', (event) => {
  if (!FINALIZED) return;
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // All or nothing: if any file fails, the install fails, the current
      // version keeps running and the next update check tries again.
      await Promise.all(
        ASSETS.map(async (path) => {
          const response = await fetch(new Request(path, { cache: 'reload' }));
          if (!response.ok) throw new Error('Could not download ' + path + ' (' + response.status + ')');
          await cache.put(path, response);
        })
      );
    })()
  );
  // Deliberately no skip-waiting here: the app decides when it is safe to switch.
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith('bb-app-') && k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || !FINALIZED) return;
  const url = new URL(request.url);

  if (url.origin !== self.location.origin) {
    // Fallback fonts that the Flutter engine may fetch: keep a copy for offline use.
    if (url.hostname === 'fonts.gstatic.com') event.respondWith(runtimeCache(request));
    return;
  }

  const path = relative(request.url);
  if (path === null || NETWORK_ONLY.includes(path)) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const key = request.mode === 'navigate' || path === '' ? 'index.html' : path;
      const hit = await cache.match(key);
      if (hit) return request.headers.has('range') ? partial(request, hit) : hit;
      try {
        return await fetch(request);
      } catch (error) {
        // Offline and not cached: for page loads, serve the cached app.
        if (request.mode === 'navigate') {
          const index = await cache.match('index.html');
          if (index) return index;
        }
        throw error;
      }
    })()
  );
});

// Audio and video elements ask for byte ranges ("Range: bytes=0-"). Answer
// those from the cache with a proper 206 partial response: some browsers
// (Safari, and Chrome in installed apps) refuse to play media otherwise.
async function partial(request, response) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range').trim());
  const body = await response.blob();
  const size = body.size;
  let start = m && m[1] !== '' ? Number(m[1]) : NaN;
  let end = m && m[2] !== '' ? Number(m[2]) : size - 1;
  if (m && m[1] === '' && m[2] !== '') {
    // "bytes=-500": the last 500 bytes.
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  }
  if (!m || Number.isNaN(start) || start >= size || end < start) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  }
  end = Math.min(end, size - 1);
  const headers = new Headers(response.headers);
  headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  headers.set('Content-Length', String(end - start + 1));
  headers.set('Accept-Ranges', 'bytes');
  return new Response(body.slice(start, end + 1, body.type), { status: 206, statusText: 'Partial Content', headers });
}

async function runtimeCache(request) {
  const cache = await caches.open(RUNTIME);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok || response.type === 'opaque') cache.put(request, response.clone());
  return response;
}
