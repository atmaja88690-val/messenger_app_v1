// OTA-WEB — pembaruan otomatis versi web (Safari tab, PWA iPhone, Chrome).
//
// HANYA berjalan bila IS_WEB. EXE, APK, dan aplikasi iOS memuat bundle dari
// dalam paketnya sendiri; /version.json di server tidak akan pernah cocok
// dengan bundle lokal itu, sehingga muat ulang di sana menjadi LOOP TANPA
// AKHIR. Jangan pernah melonggarkan penjaga ini menjadi !IS_NATIVE -- lihat
// peringatan di config/constants.ts tentang IS_WEB vs IS_NATIVE.
//
// Pembanding: BERBEDA, bukan "lebih baru". Rollback di server (pulihkan)
// dengan begitu ikut turun ke perangkat.
//
// Kebijakan muat ulang:
//   - otomatis hanya saat aplikasi dibuka/kembali dari latar belakang
//     (start, visibilitychange, pageshow bfcache) DAN keadaan aman;
//   - pemeriksaan berkala 10 menit hanya memunculkan banner;
//   - version.json berisi "wajib": true -> dimuat ulang begitu aman, kapan pun;
//   - satu ID target hanya memicu satu kali muat ulang per tab (anti-loop).
// "Aman" = tidak ada panggilan, rekaman voice note, ketikan, penyunting
// terbuka, aksi kirim yang berjalan, pesan optimistis, atau pesan _gagal
// (pesan gagal hanya hidup di memori; muat ulang akan menghapusnya).
import { IS_WEB, BUILD_ID } from '../config/constants'
import { useCallStore } from '../stores/call.store'
import { useChatStore } from '../stores/chat.store'
import { daftarSibuk, mulai, selesai } from './sibuk'

const JEDA_PERIKSA_MS = 10 * 60 * 1000
const JEDA_ULANG_WAJIB_MS = 20 * 1000
const KUNCI_SESI = 'nnim-ota-coba'
const ID_BANNER = 'nnim-ota-banner'
// Halaman pratinjau /p-<token>.html menjalankan build kandidat sebelum
// diaktifkan; di sana version.json masih milik build aktif, jadi pemeriksaan
// dimatikan agar tidak memuat ulang ke build lama.
const PRATINJAU = /^\/p-[A-Za-z0-9]+\.html$/.test(location.pathname)

interface InfoVersi {
  id?: string
  wajib?: boolean
}

let target: string | null = null
let wajib = false
let timerWajib: ReturnType<typeof setInterval> | null = null
let sedangPeriksa = false

function alasanTidakAman(): string[] {
  const alasan = daftarSibuk()
  const fase = useCallStore.getState().phase
  if (fase !== 'idle' && fase !== 'ended') alasan.push(`panggilan:${fase}`)
  let adaGagal = false
  let adaMengirim = false
  for (const daftar of Object.values(useChatStore.getState().messages)) {
    for (const m of daftar) {
      if (m._gagal) adaGagal = true
      else if (m.clientMsgId && m.id === m.clientMsgId) adaMengirim = true
    }
  }
  if (adaGagal) alasan.push('pesan-gagal')
  if (adaMengirim) alasan.push('pesan-mengirim')
  return alasan
}

function banner(tampil: boolean): void {
  let el = document.getElementById(ID_BANNER)
  if (!tampil) {
    el?.remove()
    return
  }
  if (el) return
  el = document.createElement('div')
  el.id = ID_BANNER
  Object.assign(el.style, {
    position: 'fixed',
    left: '50%',
    transform: 'translateX(-50%)',
    bottom: 'calc(16px + env(safe-area-inset-bottom, 0px))',
    zIndex: '2147483000',
    background: '#1f2937',
    color: '#f9fafb',
    border: '1px solid #374151',
    borderRadius: '10px',
    padding: '10px 14px',
    font: '14px system-ui, -apple-system, sans-serif',
    display: 'flex',
    gap: '12px',
    alignItems: 'center',
    boxShadow: '0 4px 16px rgba(0,0,0,.45)',
    maxWidth: 'calc(100vw - 32px)'
  })
  const teks = document.createElement('span')
  teks.textContent = 'Update available'
  const tombol = document.createElement('button')
  tombol.textContent = 'Reload'
  Object.assign(tombol.style, {
    background: '#2563eb',
    color: '#fff',
    border: '0',
    borderRadius: '6px',
    padding: '6px 12px',
    font: 'inherit',
    cursor: 'pointer'
  })
  tombol.addEventListener('click', () => {
    const alasan = alasanTidakAman()
    if (
      alasan.length > 0 &&
      !window.confirm('Reloading now may interrupt a call, a recording, or messages that are still sending or failed. Reload anyway?')
    ) {
      return
    }
    location.reload()
  })
  el.append(teks, tombol)
  document.body.appendChild(el)
}

function cobaMuatUlang(bolehOtomatis: boolean): void {
  if (!target) return
  const alasan = alasanTidakAman()
  if (!bolehOtomatis || alasan.length > 0) {
    if (alasan.length > 0) console.info('[OTA] pembaruan tertunda:', alasan.join(', '))
    banner(true)
    return
  }
  const kunci = `${BUILD_ID}>${target}`
  try {
    if (sessionStorage.getItem(KUNCI_SESI) === kunci) {
      console.warn('[OTA] muat ulang ke', target, 'sudah pernah dicoba di tab ini; tidak diulang agar tidak berputar')
      banner(true)
      return
    }
    sessionStorage.setItem(KUNCI_SESI, kunci)
  } catch {
    // tanpa sessionStorage tidak ada pelindung loop -> serahkan ke pengguna
    banner(true)
    return
  }
  console.info('[OTA] memuat ulang:', BUILD_ID, '->', target)
  location.reload()
}

function aturTimerWajib(): void {
  if (target && wajib) {
    if (!timerWajib) timerWajib = setInterval(() => cobaMuatUlang(true), JEDA_ULANG_WAJIB_MS)
  } else if (timerWajib) {
    clearInterval(timerWajib)
    timerWajib = null
  }
}

async function periksa(bolehOtomatis: boolean): Promise<void> {
  if (sedangPeriksa || document.visibilityState !== 'visible') return
  sedangPeriksa = true
  try {
    const r = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store', credentials: 'omit' })
    if (!r.ok) return
    // Sebelum rilis OTA pertama, /version.json dijawab index.html (try_files)
    // -> r.json() melempar -> diam. Itu disengaja.
    const info = (await r.json()) as InfoVersi
    if (!info.id || info.id === BUILD_ID) {
      target = null
      wajib = false
      aturTimerWajib()
      banner(false)
      return
    }
    target = info.id
    wajib = info.wajib === true
    aturTimerWajib()
    cobaMuatUlang(bolehOtomatis || wajib)
  } catch {
    // jaringan putus atau bukan JSON: coba lagi di pemicu berikutnya
  } finally {
    sedangPeriksa = false
  }
}

// Bungkus aksi kirim supaya muat ulang tidak memotong unggahan yang berjalan.
// Store TIDAK disunting; fungsi aslinya dipanggil apa adanya.
function bungkusAksiKirim(): void {
  const s = useChatStore.getState() as unknown as Record<string, unknown>
  const nama = ['sendText', 'sendImage', 'sendFile', 'sendVoice', 'pasteMessage', 'kirimUlangPesan']
  const ganti: Record<string, unknown> = {}
  for (const n of nama) {
    const asli = s[n]
    if (typeof asli !== 'function') continue
    ganti[n] = async (...args: unknown[]): Promise<unknown> => {
      mulai('kirim')
      try {
        return await (asli as (...a: unknown[]) => Promise<unknown>)(...args)
      } finally {
        selesai('kirim')
      }
    }
  }
  useChatStore.setState(ganti as never)
}

function tandaPratinjau(): void {
  const el = document.createElement('div')
  el.textContent = `Preview ${BUILD_ID}`
  Object.assign(el.style, {
    position: 'fixed',
    top: 'calc(4px + env(safe-area-inset-top, 0px))',
    right: '4px',
    zIndex: '2147483000',
    background: '#b45309',
    color: '#fff',
    font: '11px system-ui, sans-serif',
    padding: '2px 6px',
    borderRadius: '4px',
    pointerEvents: 'none'
  })
  document.body.appendChild(el)
}

export function mulaiOtaWeb(): void {
  if (!IS_WEB) return
  if (PRATINJAU) {
    console.info('[OTA] mode pratinjau, build', BUILD_ID)
    tandaPratinjau()
    return
  }
  bungkusAksiKirim()
  setTimeout(() => void periksa(true), 5000)
  setInterval(() => void periksa(false), JEDA_PERIKSA_MS)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void periksa(true)
  })
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) void periksa(true)
  })
}
