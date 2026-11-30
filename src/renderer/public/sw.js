// NNI Messenger — service worker untuk Web Push standar (VAPID).
//
// HANYA dipakai browser. Android native memakai FCM lewat Capacitor, Electron
// memakai IPC ke main process. Keduanya tidak pernah memuat berkas ini.
//
// SENGAJA TIDAK ADA CACHING. Service worker yang menyimpan cache dapat
// menyajikan bundle lama setelah rilis dan gagalnya senyap — pemakai melihat
// versi usang tanpa petunjuk apa pun. Berkas ini hanya mengurus push.
//
// Muatan datang dari backend sebagai hasil JSON.stringify(payload) di
// src/lib/push.ts baris 36. Bentuknya PushPayload:
//   { title, body, icon?, conversationId, messageId, senderId }

self.addEventListener('install', function () {
  // Ambil alih segera. Tanpa ini, sw.js versi baru menunggu SEMUA tab
  // ditutup sebelum aktif — pembaruan bisa tertunda berhari-hari.
  self.skipWaiting()
})

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('push', function (event) {
  var data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch (e) {
    // Muatan bukan JSON. JANGAN diam: userVisibleOnly mewajibkan kita
    // menampilkan sesuatu. Kalau tidak, browser menampilkan pesan generik
    // "situs ini diperbarui di latar belakang" atas nama kita.
    data = { title: 'NNI Messenger', body: 'Pesan baru' }
  }

  var judul = data.title || 'NNI Messenger'
  var opsi = {
    body: data.body || '',
    tag: data.conversationId || 'nnim',
    renotify: true,
    data: {
      conversationId: data.conversationId || null,
      messageId: data.messageId || null
    }
  }

  event.waitUntil(self.registration.showNotification(judul, opsi))
})

self.addEventListener('notificationclick', function (event) {
  event.notification.close()
  var convId = event.notification.data && event.notification.data.conversationId

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (daftar) {
      for (var i = 0; i < daftar.length; i++) {
        var c = daftar[i]
        if ('focus' in c) {
          c.postMessage({ jenis: 'buka-percakapan', conversationId: convId })
          return c.focus()
        }
      }
      return self.clients.openWindow('/')
    })
  )
})
