/* Notification-only worker. Gameplay, assets and private API requests stay on the network. */
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('push', event => {
  // Keep private messages off lock screens; even an empty payload gets a visible notification.
  event.waitUntil(self.registration.showNotification('Відповідь розробника', {
    body: 'Є відповідь на твоє звернення у «Графік блекауту».',
    icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', tag: 'blackout-feedback-reply',
    data: { url: '/?feedback=replies' },
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      const url = new URL(client.url);
      if (url.origin !== self.location.origin || !['/', '/index.html'].includes(url.pathname)) continue;
      await client.focus();
      client.postMessage({ type: 'feedback-open-history' });
      return;
    }
    await self.clients.openWindow('/?feedback=replies');
  })());
});
