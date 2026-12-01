import api from './api.service'
import { IS_IOS_PWA, IS_IOS_WEB, IS_WEB } from '../config/constants'

// Push web standar (VAPID). TIDAK memakai Firebase sama sekali.
//
// Separuh server sudah ada sejak awal dan terbukti lewat inspeksi 30 Nov:
//   GET  /api/push/vapid-public-key  -> { publicKey }   (push.routes.ts:9)
//   POST /api/push/subscribe         -> { platform, subscription }
//   lib/push.ts:41  JSON.parse(token.token) -> webpush.sendNotification(...)
//
// KONTRAK YANG TIDAK BOLEH DILANGGAR: push.routes.ts:30 menjalankan
// JSON.stringify(subscription), jadi yang dikirim harus OBJEK -- sub.toJSON()
// -- bukan string. Mengirim string membuat server menyimpan nilai yang
// ter-stringify dua kali; JSON.parse di push.ts mengembalikan string, webpush
// gagal membaca .endpoint, dan kegagalannya baru muncul saat ada pesan masuk,
// bukan saat mendaftar. Android memang mengirim string -- itu benar untuk
// jalurnya, lihat komentar push.ts:45.
//
// Android/iOS native dan Electron TIDAK PERNAH masuk ke sini: dijaga IS_WEB,
// yang bernilai !IS_NATIVE && !IS_ELECTRON (constants.ts:33).

let langgananTerakhir: PushSubscription | null = null

function urlBase64KeUint8Array(base64: string): Uint8Array {
  const isi = '='.repeat((4 - (base64.length % 4)) % 4)
  const b64 = (base64 + isi).replace(/-/g, '+').replace(/_/g, '/')
  const mentah = atob(b64)
  const arr = new Uint8Array(mentah.length)
  for (let i = 0; i < mentah.length; i++) arr[i] = mentah.charCodeAt(i)
  return arr
}

export function pushWebDidukung(): boolean {
  return (
    IS_WEB &&
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof window !== 'undefined' &&
    'PushManager' in window &&
    typeof Notification !== 'undefined'
  )
}

export type StatusPush = NotificationPermission | 'tidak-didukung' | 'perlu-dipasang'

// URUTAN PEMERIKSAAN PENTING. Di tab Safari biasa, Apple tidak mengekspos
// window.PushManager, jadi pushWebDidukung() bernilai false -- benar secara
// teknis, tapi menyesatkan sebagai pesan: dukungannya ada, aplikasinya saja
// yang belum dipasang. Keadaan iOS diperiksa LEBIH DULU supaya pengguna
// menerima langkah berikutnya, bukan jalan buntu.
export function izinNotifikasi(): StatusPush {
  if (IS_IOS_WEB && !IS_IOS_PWA) return 'perlu-dipasang'
  if (!pushWebDidukung()) return 'tidak-didukung'
  return Notification.permission
}

async function daftarkanServiceWorker(): Promise<ServiceWorkerRegistration> {
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' })
  await navigator.serviceWorker.ready
  return reg
}

export type HasilPush = { ok: true } | { ok: false; alasan: string }

/**
 * WAJIB dipanggil dari GESTUR PENGGUNA (klik kancing).
 * iOS 16.4+ menolak requestPermission() di luar gestur, dan menolaknya sama
 * sekali selama aplikasi belum dipasang ke layar Home.
 */
export async function aktifkanPushWeb(): Promise<HasilPush> {
  if (IS_IOS_WEB && !IS_IOS_PWA) {
    return {
      ok: false,
      alasan: 'On iPhone, add the app to your Home Screen first.'
    }
  }
  if (!pushWebDidukung()) {
    return { ok: false, alasan: 'This browser does not support Web Push.' }
  }

  let izin: NotificationPermission
  try {
    izin = await Notification.requestPermission()
  } catch {
    return { ok: false, alasan: 'The browser rejected the permission request.' }
  }
  if (izin !== 'granted') {
    return { ok: false, alasan: 'Notification permission was not granted.' }
  }

  let reg: ServiceWorkerRegistration
  try {
    reg = await daftarkanServiceWorker()
  } catch (err) {
    return { ok: false, alasan: 'Service worker registration failed: ' + (err as Error).message }
  }

  let kunci = ''
  try {
    const res = await api.get('/push/vapid-public-key')
    kunci = (res.data as { publicKey?: string }).publicKey ?? ''
  } catch {
    return { ok: false, alasan: 'Could not fetch the VAPID key from the server.' }
  }
  if (!kunci) {
    return { ok: false, alasan: 'The server did not return a VAPID key.' }
  }

  let sub: PushSubscription
  try {
    const lama = await reg.pushManager.getSubscription()
    sub =
      lama ??
      (await reg.pushManager.subscribe({
        userVisibleOnly: true,
        // TS 5.9 mempersempit BufferSource menjadi ArrayBufferView<ArrayBuffer>,
        // sementara Uint8Array bertipe ArrayBufferLike. Runtime-nya BENAR --
        // browser menerima Uint8Array apa adanya; yang tidak cocok hanya tipenya.
        applicationServerKey: urlBase64KeUint8Array(kunci) as unknown as BufferSource
      }))
  } catch (err) {
    return { ok: false, alasan: 'Push subscription failed: ' + (err as Error).message }
  }

  try {
    await api.post('/push/subscribe', { platform: 'WEB', subscription: sub.toJSON() })
  } catch (err) {
    return { ok: false, alasan: 'The server rejected the subscription: ' + (err as Error).message }
  }

  langgananTerakhir = sub
  return { ok: true }
}

/**
 * Dipanggil saat login. Hanya bekerja kalau izin SUDAH pernah diberikan --
 * tidak pernah memunculkan dialog izin sendiri. Gunanya: langganan browser
 * bisa dicabut layanan push kapan saja, dan baris PushToken di server bisa
 * terhapus oleh pembersihan 410. Ini menyambungkan keduanya kembali.
 */
export async function pulihkanPushWeb(): Promise<void> {
  if (!pushWebDidukung()) return
  if (Notification.permission !== 'granted') return
  const hasil = await aktifkanPushWeb()
  if (!hasil.ok) console.warn('[push-web] pemulihan gagal:', hasil.alasan)
}

export async function matikanPushWeb(): Promise<void> {
  if (!pushWebDidukung()) return
  try {
    const reg = await navigator.serviceWorker.getRegistration('/')
    const sub = langgananTerakhir ?? (await reg?.pushManager.getSubscription()) ?? null
    if (!sub) return
    // Bentuk badan harus SAMA PERSIS dengan saat subscribe: push.routes.ts
    // menghapus berdasarkan JSON.stringify(subscription) yang identik.
    await api.delete('/push/unsubscribe', { data: { subscription: sub.toJSON() } }).catch(() => {})
    await sub.unsubscribe().catch(() => {})
  } catch (err) {
    console.warn('[push-web] gagal berhenti berlangganan:', err)
  } finally {
    langgananTerakhir = null
  }
}
