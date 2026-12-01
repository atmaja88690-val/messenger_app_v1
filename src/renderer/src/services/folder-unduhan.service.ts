import { IS_WEB } from '../config/constants'

// Folder unduhan tetap untuk versi WEB, lewat File System Access API.
//
// HANYA Chromium (Chrome/Edge desktop). Firefox dan Safari -- termasuk Safari
// di iPhone -- tidak mengimplementasikan showDirectoryPicker, dan itu bukan
// sesuatu yang bisa ditambal dari sini. Di sana jalurnya tetap unduhan browser
// biasa, dan antarmuka HARUS mengatakannya terus terang. Tombol yang diam-diam
// tidak bekerja lebih buruk daripada tidak ada tombol -- pelajaran dari tombol
// Browse yang baru saja kita sembunyikan dari web.
//
// FileSystemDirectoryHandle TIDAK BISA disimpan di localStorage: ia bukan JSON,
// melainkan objek yang hanya bisa di-structured-clone. Karena itu IndexedDB.
//
// Electron tidak pernah masuk ke sini: dijaga IS_WEB. Jalur desktop tetap
// window.api.saveFileAs() -> dialog simpan native dengan downloadDir.

const NAMA_DB = 'nnim-folder'
const TOKO = 'handle'
const KUNCI = 'unduhan'

type Dir = FileSystemDirectoryHandle

function bukaDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(NAMA_DB, 1)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(TOKO)) req.result.createObjectStore(TOKO)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function bacaHandle(): Promise<Dir | null> {
  try {
    const db = await bukaDb()
    return await new Promise<Dir | null>((resolve) => {
      const r = db.transaction(TOKO, 'readonly').objectStore(TOKO).get(KUNCI)
      r.onsuccess = () => resolve((r.result as Dir) ?? null)
      r.onerror = () => resolve(null)
    })
  } catch {
    return null
  }
}

async function tulisHandle(h: Dir | null): Promise<void> {
  try {
    const db = await bukaDb()
    const toko = db.transaction(TOKO, 'readwrite').objectStore(TOKO)
    if (h) toko.put(h, KUNCI)
    else toko.delete(KUNCI)
  } catch {
    // Mode penyamaran atau penyimpanan diblokir. Bukan galat fatal: jalur
    // cadangan (unduhan browser) tetap bekerja.
  }
}

// queryPermission/requestPermission belum ada di lib.dom semua versi TS.
async function izinOk(h: Dir, bolehMinta: boolean): Promise<boolean> {
  const opsi = { mode: 'readwrite' }
  const any = h as unknown as {
    queryPermission?: (o: unknown) => Promise<string>
    requestPermission?: (o: unknown) => Promise<string>
  }
  try {
    if (any.queryPermission && (await any.queryPermission(opsi)) === 'granted') return true
    if (!bolehMinta || !any.requestPermission) return false
    // WAJIB dari gestur pengguna. Chrome dapat mencabut izin setelah browser
    // ditutup; inilah yang memintanya kembali, dan itu perilaku normal.
    return (await any.requestPermission(opsi)) === 'granted'
  } catch {
    return false
  }
}

function namaAman(n: string): string {
  const bersih = (n || 'berkas').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim()
  return (bersih.length > 180 ? bersih.slice(0, 180) : bersih) || 'berkas'
}

// Browser menambahkan " (1)" saat nama bentrok. getFileHandle tidak, ia menimpa.
// Tanpa ini, mengunduh dua lampiran bernama sama akan menghapus yang pertama.
async function namaBelumDipakai(dir: Dir, nama: string): Promise<string> {
  const titik = nama.lastIndexOf('.')
  const dasar = titik > 0 ? nama.slice(0, titik) : nama
  const ekst = titik > 0 ? nama.slice(titik) : ''
  let calon = nama
  for (let i = 1; i <= 50; i++) {
    try {
      await dir.getFileHandle(calon)
    } catch {
      return calon // tidak ditemukan -> boleh dipakai
    }
    calon = `${dasar} (${i})${ekst}`
  }
  return `${dasar}-${Date.now()}${ekst}`
}

export function dukungFolderWeb(): boolean {
  return (
    IS_WEB &&
    typeof window !== 'undefined' &&
    'showDirectoryPicker' in window &&
    typeof indexedDB !== 'undefined'
  )
}

export async function namaFolderWeb(): Promise<string | null> {
  if (!dukungFolderWeb()) return null
  const h = await bacaHandle()
  return h ? h.name : null
}

export type HasilFolder = { ok: true; nama: string } | { ok: false; alasan: string }

/** WAJIB dipanggil dari gestur pengguna (klik kancing). */
export async function pilihFolderWeb(): Promise<HasilFolder> {
  if (!dukungFolderWeb()) {
    return { ok: false, alasan: 'This browser does not support folder selection.' }
  }
  try {
    const minta = (window as unknown as {
      showDirectoryPicker: (o: unknown) => Promise<Dir>
    }).showDirectoryPicker
    const h = await minta({ id: 'nnim-unduhan', mode: 'readwrite', startIn: 'downloads' })
    if (!(await izinOk(h, true))) {
      return { ok: false, alasan: 'Write permission for that folder was not granted.' }
    }
    await tulisHandle(h)
    return { ok: true, nama: h.name }
  } catch (e) {
    const err = e as Error
    // Pengguna menutup dialog. Bukan galat, jadi tidak ada pesan merah.
    if (err?.name === 'AbortError') return { ok: false, alasan: '' }
    return { ok: false, alasan: 'Could not select folder: ' + (err?.message ?? String(e)) }
  }
}

export async function lupakanFolderWeb(): Promise<void> {
  await tulisHandle(null)
}

/**
 * Mengembalikan true bila berkas BERHASIL ditulis ke folder pilihan.
 * Mengembalikan false untuk SEMUA keadaan lain -- tidak didukung, folder belum
 * dipilih, izin dicabut, disk penuh, apa pun. Pemanggil wajib memperlakukan
 * false sebagai "pakai jalur unduhan browser", bukan sebagai kegagalan.
 * Kegagalan di sini TIDAK BOLEH membuat pengguna kehilangan berkasnya.
 */
export async function simpanKeFolderWeb(namaBerkas: string, blob: Blob): Promise<boolean> {
  if (!dukungFolderWeb()) return false
  try {
    const dir = await bacaHandle()
    if (!dir) return false
    if (!(await izinOk(dir, true))) return false

    const nama = await namaBelumDipakai(dir, namaAman(namaBerkas))
    const berkas = await dir.getFileHandle(nama, { create: true })
    const tulis = await berkas.createWritable()
    await tulis.write(blob)
    await tulis.close()
    return true
  } catch (err) {
    console.warn('[folder-unduhan] gagal menulis, jatuh ke unduhan browser:', err)
    return false
  }
}
