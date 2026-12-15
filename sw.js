// 受験ノートの Service Worker
// ・アプリ本体を端末に保存して、次から一瞬で開く（電波がなくても開ける）。裏で新しい版を取りに行き、変わっていたら画面に知らせる
// ・Muse からの通知を出し、タップしたらアプリを開く
const CACHE = 'juken-shell-v1'
const SHELL = ['./', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png']

self.addEventListener('install', (e) => {
  self.skipWaiting()
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}))
})
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k)
  await self.clients.claim()
})()))

// 新しい版を見つけたか（あとから開いた画面に聞かれたら答える）
let updated = false
self.addEventListener('message', (e) => {
  if (e.data === 'updated?' && updated) e.source?.postMessage('updated')
})

const tell = async (msg) => {
  for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage(msg)
}

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  // 同じ場所のアプリ本体とアイコンだけ。サーバー（同期）や他のサイトには触らない
  if (url.origin !== self.location.origin) return
  const scope = new URL(self.registration.scope)
  if (!url.pathname.startsWith(scope.pathname)) return
  const isPage = req.mode === 'navigate'
  const key = isPage ? './' : req
  if (!isPage && (url.search || url.pathname === scope.pathname || !SHELL.some((p) => new URL(p, scope).pathname === url.pathname))) return
  // 開き直した画面は保存してある最新の版なので、知らせはいったん消す
  if (isPage) updated = false
  e.respondWith((async () => {
    const cache = await caches.open(CACHE)
    const old = await cache.match(key)
    // 比べる用の写し（old そのものは画面に渡すので、先に取っておく）
    const before = isPage && old ? old.clone().text() : null
    const fresh = fetch(isPage ? new Request(scope.href, { cache: 'no-cache' }) : req).then(async (res) => {
      if (!res.ok) return res
      const copy = res.clone()
      if (before) {
        const [a, b] = await Promise.all([before, res.clone().text()])
        await cache.put(key, copy)
        if (a !== b) {
          updated = true
          await tell('updated')
        }
      } else await cache.put(key, copy)
      return res
    })
    if (old) {
      e.waitUntil(fresh.catch(() => {}))
      return old
    }
    return fresh
  })())
})

self.addEventListener('push', (e) => {
  let d = {}
  try {
    d = e.data ? e.data.json() : {}
  } catch {
    d = { body: e.data ? e.data.text() : '' }
  }
  e.waitUntil(
    self.registration.showNotification(d.title || '受験ノート', {
      body: d.body || 'Museから知らせが届きました',
      tag: d.cmd != null ? 'juken-' + d.cmd : 'juken',
      icon: 'icon-192.png',
      badge: 'icon-192.png',
      // url：開く画面（#review など）。アプリの中の画面だけにする
      data: { hash: typeof d.url === 'string' && /^#[a-z]+$/.test(d.url) ? d.url : '' },
    }),
  )
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const url = self.registration.scope
  const hash = (e.notification.data && e.notification.data.hash) || ''
  e.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const c of all) {
        if (c.url.startsWith(url)) {
          await c.focus()
          c.postMessage('sync')
          if (hash) c.postMessage('open:' + hash)
          return
        }
      }
      await self.clients.openWindow(url + hash)
    })(),
  )
})
