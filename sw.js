/* Lưu sẵn phần mềm để mở được khi không có mạng. Đổi số phiên bản mỗi lần cập nhật. */
const V = 'resize-9';
const A = ['./', 'app.css', 'app.js', 'files.js', 'image.js', 'media.js', 'pdfs.js', 'worker.js', 'lib/image-libs.js', 'lib/mediabunny.js', 'lib/mp3-encoder.js', 'lib/pdf.js', 'lib/pdf-worker.js', 'lib/pdf-data.js', 'lib/pdf-lib.js', 'manifest.webmanifest', 'icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'icon-mask-512.png',
  ...['latin', 'vietnamese'].flatMap(s => [400, 600, 700].map(w => `fonts/${s}-${w}.woff2`))];
addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(A.map(u => new Request(u, { cache: 'no-cache' })))).then(() => skipWaiting())));
addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== V).map(x => caches.delete(x)))).then(() => clients.claim())));
addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(V).then(c => c.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreSearch: true })).then(r => r || fetch(e.request)));
});
