// 受験ノートの Service Worker：Muse からの通知を出し、タップしたらアプリを開く（オフライン用の保存はしない）
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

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
      data: { url: self.registration.scope },
    }),
  )
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const url = self.registration.scope
  e.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const c of all) {
        if (c.url.startsWith(url)) {
          await c.focus()
          c.postMessage('sync')
          return
        }
      }
      await self.clients.openWindow(url)
    })(),
  )
})
