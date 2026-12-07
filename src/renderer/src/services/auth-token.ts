import { IS_WEB, IS_IOS_PWA, TOKEN_KEY } from '../config/constants'

/**
 * Satu-satunya pintu baca/tulis ACCESS TOKEN.
 *
 * - Native (Android/Electron): localStorage -- PERSIS seperti sebelumnya,
 *   jadi auto-login APK/EXE tidak berubah sedikit pun.
 * - TAB SAFARI biasa: sessionStorage. Tidak ada refresh token sama sekali;
 *   token diperbarui SERVER lewat WebSocket (event token_renew) selama soket
 *   hidup. Tutup tab atau sesi dicabut server = login ulang (keputusan 2b).
 *   KEPUTUSAN 2b MASIH BERLAKU UNTUK TAB, dan itu disengaja: tab sering
 *   dipakai di perangkat yang bukan milik pengguna.
 * - PWA TERPASANG di layar Home iPhone (IS_IOS_PWA): localStorage, dan
 *   server menyerahkan refresh token. Swipe di iPhone membunuh proses --
 *   sessionStorage terikat satu browsing context, jadi ia KOSONG saat
 *   dibuka lagi. Itu spesifikasi web, bukan keanehan Apple.
 *   WebKit menyatakan domain aplikasi layar Home DIKECUALIKAN dari batas
 *   7 hari ITP, jadi localStorage di sini tidak disapu seperti di tab.
 */
const tempat = (): Storage => (IS_WEB && !IS_IOS_PWA ? sessionStorage : localStorage)

export function getAccessToken(): string | null {
  try {
    return tempat().getItem(TOKEN_KEY)
  } catch {
    return null
  }
}

export function setAccessToken(token: string): void {
  try {
    tempat().setItem(TOKEN_KEY, token)
  } catch {
    /* penyimpanan diblokir (mode privat) -- sesi tetap jalan di memori soket */
  }
}

export function removeAccessToken(): void {
  try {
    tempat().removeItem(TOKEN_KEY)
  } catch {
    /* abaikan */
  }
}
