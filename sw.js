/* Seven Hours — service worker (offline caching + ongoing timer notification) */
const CACHE = 'seven-hours-v0.2.1-dbg2';
const ASSETS = [
  './',
  './index.html',
  './records.html',
  './manifest.webmanifest',
  './icon.svg'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  // network-first for navigations so updates show; fall back to cache offline
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req).then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(req, copy));
        return res;
      }).catch(() => caches.match(req).then(r => r || caches.match('./index.html')))
    );
    return;
  }
  // cache-first for other assets
  e.respondWith(
    caches.match(req).then(cached => cached || fetch(req).then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(req, copy));
      return res;
    }).catch(() => cached))
  );
});

/* ===== ongoing timer notification =====
   The page posts {type:'timer', ...} messages describing the running timer.
   The SW shows a persistent (ongoing) notification and re-fires a 45-min nudge.
   Buttons (Pause/Finish) post back to the page, or wake it if closed. */
const NTAG = 'seven-hours-active';        // single reusable notification
let nudgeAt = 0;                          // timestamp (ms) of the next 45-min nudge

function fmtMS(sec){
  sec = Math.max(0, Math.round(sec));
  const m = Math.floor(sec/60), s = sec%60;
  return m + 'm' + (s ? ' ' + String(s).padStart(2,'0') + 's' : '');
}
function goalLabel(sec){
  const m = Math.round(sec/60);
  if (m < 60) return m + 'm';
  const h = Math.floor(m/60), mm = m%60;
  return mm ? h+'h '+mm+'m' : h+'h';
}

async function showActive(d, opts){
  opts = opts || {};
  const elapsed = d.elapsed || 0;
  const goal = d.goal || 0;
  const over = elapsed > goal && goal > 0;
  const doneMin = Math.floor(elapsed/60);           // whole minutes only
  const body = goal
    ? (over ? `+${goalLabel(elapsed-goal)} past ${goalLabel(goal)} goal`
            : `${doneMin}m / ${goalLabel(goal)} done`)
    : `${doneMin}m done`;
  try {
    await self.registration.showNotification(d.name || 'Timer running', {
      tag: NTAG,
      body,
      icon: './icon.svg',
      badge: './icon.svg',
      silent: !opts.alert,               // ongoing updates are silent; the 45-min nudge is not
      renotify: !!opts.alert,
      requireInteraction: true,          // persist in the drawer (Android "ongoing" feel)
      vibrate: opts.alert ? [120,60,120] : undefined,
      data: { i: d.i, kind: 'active' },
      // single action only — some Androids (OxygenOS) mislabel multiple action
      // buttons with the same id; one button + body-tap keeps it unambiguous
      actions: [
        { action: 'pause', title: 'Pause' }
      ]
    });
  } catch (e) { /* notifications may be disabled */ }
}

async function clearActive(){
  const ns = await self.registration.getNotifications({ tag: NTAG });
  ns.forEach(n => n.close());
  nudgeAt = 0;
}

self.addEventListener('message', e => {
  const msg = e.data || {};
  if (msg.type === 'timer') {
    // running timer state pushed from the page
    if (msg.running) {
      const now = Date.now();
      // (re)arm the 45-min nudge relative to when this running stretch began
      if (msg.stretchStart) nudgeAt = msg.stretchStart + 45*60*1000;
      const due = nudgeAt && now >= nudgeAt;
      if (due) nudgeAt = now + 45*60*1000;   // repeating: schedule the next one
      e.waitUntil(showActive(msg, { alert: due }));
    } else {
      e.waitUntil(clearActive());
    }
  } else if (msg.type === 'clear') {
    e.waitUntil(clearActive());
  }
});

self.addEventListener('notificationclick', e => {
  const action = e.action;
  const i = e.notification.data && e.notification.data.i;
  e.notification.close();
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // tell an open page to act; if none open, open one carrying the action
    if (all.length) {
      all[0].postMessage({ type: 'notif-action', action: action || 'open', i });
      if ('focus' in all[0]) await all[0].focus();
    } else {
      const url = './index.html' + (action ? ('#act=' + action + '&i=' + i) : '');
      await self.clients.openWindow(url);
    }
  })());
});
