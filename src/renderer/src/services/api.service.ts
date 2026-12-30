import axios, { AxiosInstance, InternalAxiosRequestConfig } from 'axios'
import { API_URL, TOKEN_KEY, REFRESH_KEY, IS_WEB, IS_IOS_PWA } from '../config/constants'
import { getAccessToken, setAccessToken, removeAccessToken } from './auth-token'
import type { LoginResponse, AuthTokens, UserStatus, User } from '../types'
import {
  scheduleProactiveRefresh,
  clearProactiveRefresh,
  setRefreshing
} from './token-scheduler.service'
import { Preferences } from '@capacitor/preferences'

const api: AxiosInstance = axios.create({
  baseURL: API_URL,
  timeout: 15000,
  headers: { 'Content-Type': 'application/json' }
})

api.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  const token = getAccessToken()
  if (token && config.headers) {
    config.headers.Authorization = `Bearer ${token}`
    // Cap token yang BENAR-BENAR dibawa permintaan ini. Tanpa cap ini, saat
    // 401 kembali kita tidak bisa membedakan "token memang mati" dari "token
    // sudah diganti penyegaran lain sejak permintaan ini berangkat".
    ;(config as InternalAxiosRequestConfig & { __tokenUsed?: string }).__tokenUsed = token
  }
  return config
})

let isReactiveRefreshing = false
let refreshQueue: Array<(token: string | null) => void> = []

function drainQueue(token: string | null) {
  refreshQueue.forEach((cb) => cb(token))
  refreshQueue = []
}

// Bedakan: apakah error refresh karena SERVER menolak (401/403 = token invalid)
// atau karena NETWORK (gak ada response = offline/timeout/DNS).
function isAuthRejection(err: unknown): boolean {
  const status = (err as { response?: { status?: number } })?.response?.status
  return status === 401 || status === 403
}

function hardLogout() {
  removeAccessToken()
  localStorage.removeItem(REFRESH_KEY)
  Preferences.remove({ key: TOKEN_KEY }).catch(() => {})
  Preferences.remove({ key: REFRESH_KEY }).catch(() => {})
  clearProactiveRefresh()
  window.dispatchEvent(new Event('bsi:logout'))
}

/**
 * Refresh token.
 * - Sukses → simpan token baru, jadwalkan proaktif, return token.
 * - Gagal NETWORK → THROW (token DIPERTAHANKAN; akan dicoba lagi saat online/wake).
 * - Gagal AUTH (401/403) → hardLogout + return null (refresh token beneran invalid).
 */
// Satu refresh pada satu waktu. Penjadwal proaktif dan interceptor 401 bisa
// menembak bersamaan dengan token yang SAMA. Server mencabut token lama begitu
// yang pertama berhasil (auth.routes.ts: session.update revokedAt + create),
// jadi yang kedua dapat 401 atas sesi yang sebenarnya masih hidup.
let inFlightRefresh: Promise<string | null> | null = null

async function performTokenRefresh(): Promise<string | null> {
  if (inFlightRefresh) return inFlightRefresh
  inFlightRefresh = doTokenRefresh().finally(() => { inFlightRefresh = null })
  return inFlightRefresh
}

async function doTokenRefresh(): Promise<string | null> {
  const storedRefresh = localStorage.getItem(REFRESH_KEY)
  if (!storedRefresh) {
    hardLogout()
    return null
  }

  try {
    const { data } = await axios.post<AuthTokens>(
      `${API_URL}/auth/refresh`,
      { refreshToken: storedRefresh },
      { timeout: 15000 }
    )
    setAccessToken(data.accessToken)
    Preferences.set({ key: TOKEN_KEY, value: data.accessToken }).catch(() => {})
    localStorage.setItem(REFRESH_KEY, data.refreshToken)
    Preferences.set({ key: REFRESH_KEY, value: data.refreshToken }).catch(() => {})

    scheduleProactiveRefresh(data.accessToken, async () => {
      const newToken = await performTokenRefresh()
      if (newToken) {
        import('./ws.service').then(({ wsService }) => {
          wsService.reconnectNow()
        })
      }
    })

    return data.accessToken
  } catch (err) {
    if (isAuthRejection(err)) {
      // Kalau REFRESH_KEY di localStorage sudah BERGANTI, refresh lain menang
      // duluan dan menyimpan token baru. 401 ini milik pecundang balapan, bukan
      // tanda sesi mati -- menghapus token di sini akan mematikan auto-login
      // yang seharusnya bertahan melewati shutdown laptop.
      const current = localStorage.getItem(REFRESH_KEY)
      if (current && current !== storedRefresh) {
        return getAccessToken()
      }
      // Server bilang refresh token invalid → logout beneran
      hardLogout()
      return null
    }
    // NETWORK error (offline/timeout/DNS) → JANGAN logout. Token dipertahankan.
    // Lempar ke pemanggil; token-scheduler akan retry saat online/wake.
    console.warn('[api] Refresh gagal karena network — token dipertahankan, akan dicoba lagi saat online.')
    throw err
  }
}

api.interceptors.response.use(
  (res) => res,
  async (error) => {
    const original = error.config

    const isAuthEndpoint =
      original?.url?.includes('/auth/refresh') ||
      original?.url?.includes('/auth/logout')

    if (error.response?.status !== 401 || isAuthEndpoint || !original) {
      return Promise.reject(error)
    }

    // JALUR PECUNDANG BALAPAN. Penyegaran lain -- penjadwal proaktif, atau
    // permintaan lain yang duluan kena 401 -- bisa sudah menyimpan token baru
    // sejak permintaan ini berangkat. Kalau begitu 401-nya SUDAH BASI: token
    // yang sah ada di tangan, tinggal dipakai. Dulu permintaan seperti ini
    // langsung ditolak, dan itulah yang memunculkan kotak "HTTP 401" pada
    // gambar sekaligus daftar chat yang kadang kosong setelah laptop bangun.
    const tokenSekarang = getAccessToken()
    const tokenDipakai = (original as { __tokenUsed?: string }).__tokenUsed
    const ulangBasi = (original as { __staleRetry?: number }).__staleRetry ?? 0
    if (tokenSekarang && tokenDipakai && tokenSekarang !== tokenDipakai && ulangBasi < 2) {
      ;(original as { __staleRetry?: number }).__staleRetry = ulangBasi + 1
      original.headers.Authorization = `Bearer ${tokenSekarang}`
      return api(original)
    }

    // TAB SAFARI: tidak ada refresh token. Token hanya diperbarui server lewat
    // WS (token_renew). 401 yang TIDAK basi (sudah dicek di atas) berarti sesi
    // sudah dicabut server -> kembali ke login.
    //
    // PWA TERPASANG melewati blok ini dan jatuh ke jalur di bawahnya -- jalur
    // yang sama dengan APK dan EXE -- karena ia MEMANG punya refresh token.
    // Tanpa pengecualian ini, PWA yang tokennya kedaluwarsa akan di-logout
    // alih-alih disegarkan, dan gejalanya sama persis dengan sebelum
    // seluruh pekerjaan ini.
    if (IS_WEB && !IS_IOS_PWA) {
      hardLogout()
      return Promise.reject(error)
    }

    if (original._retry) {
      return Promise.reject(error)
    }

    const storedRefresh = localStorage.getItem(REFRESH_KEY)
    if (!storedRefresh) {
      hardLogout()
      return Promise.reject(error)
    }

    original._retry = true

    if (isReactiveRefreshing) {
      return new Promise((resolve, reject) => {
        refreshQueue.push((token: string | null) => {
          // token null TIDAK berarti tidak ada token: refresh yang kalah
          // balapan mengembalikan null sementara penyegaran pemenang sudah
          // menyimpan token baru. Menolak di sini membuang permintaan yang
          // sebenarnya masih bisa jalan. Kalau memang sudah logout,
          // localStorage kosong dan penolakan tetap terjadi.
          const dipakai = token ?? getAccessToken()
          if (!dipakai) return reject(error)
          original.headers.Authorization = `Bearer ${dipakai}`
          resolve(api(original))
        })
      })
    }

    isReactiveRefreshing = true
    setRefreshing(true)

    try {
      const newToken = await performTokenRefresh()
      if (!newToken) {
        drainQueue(null)
        return Promise.reject(error)
      }
      drainQueue(newToken)
      import('./ws.service').then(({ wsService }) => {
        wsService.reconnectNow()
      })
      original.headers.Authorization = `Bearer ${newToken}`
      return api(original)
    } catch (err) {
      // performTokenRefresh throw HANYA untuk network error.
      // Network → JANGAN logout; biarkan request gagal, app tetap login,
      // token-scheduler akan refresh saat online/wake.
      drainQueue(null)
      console.warn('[api] 401 + refresh gagal network — tetap login, menunggu online.')
      return Promise.reject(err)
    } finally {
      isReactiveRefreshing = false
      setRefreshing(false)
    }
  }
)

// Auth
export const authApi = {
  login: (username: string, password: string) =>
    // WEB memakai rute khusus: sesi bertanda platform WEB.
    //
    // { pwa: true } hanya dikirim dari PWA TERPASANG. Server membacanya dan
    // menyerahkan refreshToken, menandai sesinya deviceLabel "PWA", dan
    // memberinya umur 30 hari alih-alih 12 jam (backend commit edc2af7).
    // Tanpa penanda itu, balasannya SAMA PERSIS seperti sebelumnya -- tab
    // Safari tidak melihat perbedaan apa pun.
    api.post<LoginResponse>(
      IS_WEB ? '/auth/web/login' : '/auth/login',
      IS_IOS_PWA ? { username, password, pwa: true } : { username, password }
    ),
  logout: () =>
    axios.post(
      `${API_URL}/auth/logout`,
      {},
      {
        headers: {
          Authorization: `Bearer ${getAccessToken() ?? ''}`,
          'Content-Type': 'application/json'
        },
        timeout: 5000
      }
    ).catch(() => {}),
  refresh: (refreshToken: string) =>
    api.post<AuthTokens>('/auth/refresh', { refreshToken }),
  changePassword: (password: string) =>
    api.post<{ ok: boolean }>('/auth/change-password', { password })
}

// Users
export const usersApi = {
  me: () => api.get<{ user: User }>('/users/me'),
  // Field PERSIS sesuai PATCH /users/me backend (Zod-style validation di
  // users.routes.ts) -- BUKAN mengikuti interface User frontend yang lebih luas.
  // email SENGAJA TIDAK ADA -- backend tidak menerimanya di endpoint ini.
  // String kosong pada field opsional akan MENGHAPUS nilai (backend: trim().slice() || null).
  updateMe: (data: Partial<{
    displayName: string
    status: UserStatus
    firstName: string
    lastName: string
    nickname: string
    phone: string
    jobTitle: string
    jobDepartment: string
  }>) => api.patch<{ user: User }>('/users/me', data),
  uploadAvatar: (file: File) => {
    const form = new FormData()
    form.append('avatar', file)
    return api.post('/users/me/avatar', form, {
      headers: { 'Content-Type': 'multipart/form-data' }
    })
  }
}

// Admin — semua route di-guard requireAdmin() di backend.
// Frontend guard hanya untuk UX; backend tetap penentu keamanan.
export const adminApi = {
  listUsers: (params?: { page?: number; limit?: number; search?: string }) =>
    api.get('/admin/users', { params }),
  stats: () => api.get('/admin/stats'),
  activate: (id: string) => api.patch(`/admin/users/${id}/activate`),
  deactivate: (id: string) => api.patch(`/admin/users/${id}/deactivate`),
  setAdmin: (id: string, isAdmin: boolean) =>
    api.patch(`/admin/users/${id}/set-admin`, { isAdmin }),
  // Menggantikan setAdmin. Daftar nilainya DIPERIKSA ULANG di server --
  // isi dropdown bukan pembatasan, hanya kenyamanan.
  setAccountType: (id: string, accountType: 'USER' | 'ADMIN' | 'PASIEN') =>
    api.patch(`/admin/users/${id}/account-type`, { accountType }),
  createUser: (data: { username: string; displayName: string; password: string; email?: string; accountType: 'USER' | 'PASIEN' }) =>
    api.post('/admin/users', data),
  updateUser: (
    id: string,
    data: { displayName?: string; username?: string; email?: string | null }
  ) => api.patch(`/admin/users/${id}`, data),
  deleteUser: (id: string) => api.delete(`/admin/users/${id}`),
  setPassword: (id: string, password: string) =>
    api.patch(`/admin/users/${id}/password`, { password })
}

// DB Admin -- backup/restore database. Guard requireModerator() KETAT di
// backend (BUKAN requireAdminOrModerator seperti adminApi di atas) --
// hanya MODERATOR, ADMIN biasa TIDAK bisa akses endpoint ini.
export const dbAdminApi = {
  listBackups: () => api.get('/dbadmin/backups'),
  createBackup: () => api.post('/dbadmin/backups', {}, { timeout: 125000 }),
  downloadBackup: async (filename: string): Promise<Blob> => {
    const res = await api.get(`/dbadmin/backups/${encodeURIComponent(filename)}/download`, {
      responseType: 'blob'
    })
    return res.data
  },
  triggerRestore: (filename: string) => api.post('/dbadmin/restore', { filename }),
  restoreStatus: () => api.get('/dbadmin/restore-status')
}

// filesApi -- /api/files, HANYA BACA. Backend-nya commit aa4a693.
//
// Token TIDAK dipasang di sini: interceptor permintaan di atas sudah
// menempelkan Authorization pada setiap panggilan lewat `api`. Memasang
// sendiri berarti ada dua tempat yang harus diperbaiki saat skema token
// berubah, dan satu di antaranya akan terlewat.
//
// Tanpa generik, sama seperti dbAdminApi di atas. Bentuk datanya
// dinyatakan sebagai interface di FileExplorerPage, bukan di sini --
// supaya gaya berkas ini tetap satu macam.
//
// downloadObject DITURUNKAN dari downloadBackup, bukan ditulis ulang:
// responseType dan cara mengembalikan nilainya ikut apa adanya, karena
// menebak salah satunya menghasilkan berkas unduhan yang rusak tanpa
// satu pun galat di layar.
export const filesApi = {
  listBuckets: () => api.get('/files/buckets'),
  listObjects: (bucket: string, prefix: string, cursor: string | null) =>
    api.get('/files/list', { params: { bucket, prefix, cursor: cursor ?? undefined } }),
  downloadObject: async (bucket: string, key: string): Promise<Blob> => {
    const res = await api.get(`/files/download?bucket=${encodeURIComponent(bucket)}&key=${encodeURIComponent(key)}`, {
      responseType: 'blob'
    })
    return res.data
  }
}

// Direktori user untuk memulai percakapan (bukan admin-only).
// Backend hanya mengirim: id, username, displayName, avatarKey, status.
export const directoryApi = {
  list: (search?: string) =>
    api.get('/users', { params: search ? { search } : undefined })
}


// Conversations
export const conversationsApi = {
  updateSettings: (id: string, body: { favorite?: boolean; mutedUntil?: string | null }) =>
    api.patch(`/conversations/${id}/settings`, body),
  list: () => api.get('/conversations'),
  // Kontrak backend (conversations.routes.ts): { targetUserId } dan { title, memberIds }.
  // Nama field lama ({ userId }, { name, userIds }) tidak cocok -> selalu 400.
  createDm: (targetUserId: string) => api.post('/conversations/dm', { targetUserId }),
  createGroup: (title: string, memberIds: string[]) =>
    api.post('/conversations/group', { title, memberIds })
}

// Messages
export interface AttachmentInput {
  storageKey: string
  fileName: string
  mimeType: string
  sizeBytes: number
  width?: number
  height?: number
  durationMs?: number
  waveformPeaks?: number[]
}

export const messagesApi = {
  // Kursor dua arah, cocok dengan listSchema di messages.routes.ts:
  //   beforeSeq -> menggulung riwayat ke ATAS (seq < kursor)
  //   afterSeq  -> menyusul pesan yang TERLEWAT setelah soket tersambung
  //                ulang (seq > kursor); server mengurutkannya menaik supaya
  //                bloknya pasti bersambung dengan kursor, tanpa lubang
  // Server menjawab 400 bila keduanya dikirim bersamaan.
  //
  // Parameter lama bernama `before` dan TIDAK PERNAH dibaca server -- zod
  // mengabaikan kunci tak dikenal, sehingga server selalu mengembalikan
  // halaman terbaru. Tidak ada pemanggil yang pernah mengisinya, jadi
  // penggantian ini tidak memutus apa pun; typecheck yang menjaganya.
  //
  // Objek bernama dipilih, bukan argumen posisional: list(id, undefined, '40')
  // gampang tertukar urutannya dan TypeScript tidak akan menolaknya karena
  // sama-sama string.
  list: (
    convId: string,
    opts?: { beforeSeq?: string; afterSeq?: string; limit?: number }
  ) => api.get(`/messages/${convId}`, { params: { ...(opts ?? {}) } }),
  send: (
    convId: string,
    content: string,
    clientMsgId: string,
    opts?: {
      type?: 'TEXT' | 'IMAGE' | 'FILE' | 'AUDIO'
      attachments?: AttachmentInput[]
      replyToId?: string
    }
  ) =>
    api.post(`/messages/${convId}`, {
      content,
      clientMsgId,
      type: opts?.type ?? 'TEXT',
      ...(opts?.attachments ? { attachments: opts.attachments } : {}),
      ...(opts?.replyToId ? { replyToId: opts.replyToId } : {})
    }),
  delete: (convId: string, messageId: string) =>
    api.delete(`/messages/${convId}/${messageId}`),
  // Satu endpoint untuk dua arah: backend menghapus barisnya bila
  // kombinasi (pesan, pengguna, emoji) sudah ada. Tidak ada rute unreact.
  react: (convId: string, messageId: string, emoji: string) =>
    api.post(`/messages/${convId}/${messageId}/react`, { emoji }),
  edit: (convId: string, messageId: string, content: string) =>
    api.patch(`/messages/${convId}/${messageId}`, { content }),
  pin: (convId: string, messageId: string) =>
    api.post(`/messages/${convId}/${messageId}/pin`),
  // Rute tersendiri karena pesan yang disematkan bisa berada jauh di atas
  // dan belum ikut termuat -- spanduk sematan tetap harus tampil.
  pinned: (convId: string) => api.get(`/messages/${convId}/pinned`),
  star: (convId: string, messageId: string) =>
    api.post(`/messages/${convId}/${messageId}/star`),
  // Klien hanya menyebut pesan mana yang disalin. Server yang membaca
  // lampiran asal dan menentukan kunci penyimpanan baru -- storageKey
  // tidak pernah datang dari sini.
  copy: (convId: string, sourceMessageId: string, clientMsgId: string) =>
    api.post(`/messages/${convId}/copy`, { sourceMessageId, clientMsgId })
}

// Attachments — R3: stream via backend (BUKAN presigned URL)
// Instance axios memakai timeout 15 detik yang ditetapkan untuk permintaan
// JSON kecil. Unduhan biner mewarisinya, dan foto beberapa ratus kilobyte
// di jaringan kantor yang sibuk bisa melewatinya -- axios lalu MEMBATALKAN
// sendiri permintaannya (ECONNABORTED), yang di layar terbaca seperti
// kegagalan server padahal servernya menjawab dalam hitungan milidetik.
// Diukur 31 Agu: MinIO menjawab 4-45 ms, backend < 1,7 detik.
const BLOB_TIMEOUT = 60000

export const nudgeApi = {
  // Colek. 202 = terkirim, 429 = masih dalam jeda 30 detik per pasangan.
  send: (conversationId: string) => api.post(`/nudge/${conversationId}`)
}

export const attachmentsApi = {
  getFile: async (attachmentId: string): Promise<string> => {
    const res = await api.get(`/attachments/file/${attachmentId}`, {
      responseType: 'blob',
      timeout: BLOB_TIMEOUT
    })
    return URL.createObjectURL(res.data)
  },
  // Avatar -- R3 sama seperti getFile, tapi 404 (user belum punya avatar) BUKAN error;
  // dikembalikan sebagai null supaya pemanggil bisa fallback ke inisial huruf tanpa try/catch.
  // JANGAN di-cache global seperti blobCache di AttachmentImage.tsx -- avatarKey backend
  // deterministik per-user (avatars/{userId}.{ext}), jadi cache permanen bisa sajikan
  // avatar basi setelah user ganti foto. Cleanup blob URL jadi tanggung jawab komponen.
  getAvatar: async (userId: string, version?: number | null): Promise<string | null> => {
    try {
      const qs = version != null ? `?v=${version}` : ''
      const res = await api.get(`/users/${userId}/avatar${qs}`, {
        responseType: 'blob',
        timeout: BLOB_TIMEOUT
      })
      return URL.createObjectURL(res.data)
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 404) return null
      throw err
    }
  },
  // Upload file mentah ke conversation tertentu — balikan dipakai sebagai
  // entri attachments[] saat kirim pesan (messagesApi.send).
  // Pesan suara punya endpoint sendiri karena server men-transcode ke AAC/M4A
  // dan menaruhnya di bucket khusus. Balikannya membawa durationMs hasil
  // ffprobe -- durasi versi server, bukan tebakan MediaRecorder di klien.
  //
  // timeout DINAIKKAN dari 15 detik bawaan instance: transcode rekaman panjang
  // bisa melewatinya, dan axios akan membatalkan SETELAH berkasnya terunggah --
  // pengguna melihat "gagal" padahal servernya sedang bekerja dengan benar.
  uploadVoice: async (conversationId: string, blob: Blob): Promise<AttachmentInput> => {
    const form = new FormData()
    form.append('file', blob, 'voice.webm')
    const res = await api.post(`/attachments/voice/${conversationId}`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 90000
    })
    return res.data
  },
  // timeout DISAMAKAN dengan unduhan biner. Sebelumnya inilah satu-satunya
  // transfer biner yang masih memakai 15 detik bawaan instance, padahal
  // kecepatan UNGGAH di 4G jauh di bawah kecepatan unduh -- foto beberapa
  // ratus kilobyte dari Android rutin melewatinya dan axios membatalkan
  // sendiri (ECONNABORTED), terbaca sebagai gagal kirim gambar padahal
  // server sehat. Bandingkan uploadVoice yang sudah memakai 90000.
  upload: async (conversationId: string, file: File): Promise<AttachmentInput> => {
    const form = new FormData()
    form.append('file', file)
    const res = await api.post(`/attachments/upload/${conversationId}`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: BLOB_TIMEOUT
    })
    return res.data
  }
}

export default api

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    isReactiveRefreshing = false
    refreshQueue = []
  })
}
