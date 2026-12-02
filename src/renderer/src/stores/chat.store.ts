import { create } from 'zustand'
import { nanoid } from 'nanoid'
import type { Conversation, Message, Attachment, UserStatus } from '../types'
import { conversationsApi, messagesApi, attachmentsApi } from '../services/api.service'
import { waitForServer } from '../services/server-breath.service'
import { wsService } from '../services/ws.service'
import { useAuthStore } from './auth.store'

// ─── Catch-up setelah soket tersambung ulang ──────────────────────────────
// Disimpan di tingkat modul, bukan di state zustand: nilainya tidak pernah
// dirender, dan menaruhnya di state hanya memicu render ulang tanpa guna.
let pulihSedangJalan = false
let pulihSelesaiAt = 0
const PULIH_JEDA_MIN_MS = 3_000
const PULIH_MAX_HALAMAN = 10
const PULIH_UKURAN_HALAMAN = 50
// Batas pesan keluar yang dicoba ulang dalam satu pemulihan. Perangkat yang
// lama offline bisa menumpuk banyak; mengirim semuanya sekaligus setelah
// jaringan baru pulih adalah cara tercepat membuatnya gagal lagi.
const PULIH_MAX_KIRIM_ULANG = 20

/**
 * seq tertinggi yang BENAR-BENAR berasal dari server.
 *
 * seq bertipe `string | number | undefined` (types/index.ts): STRING pada
 * lastMessage ringkas, NUMBER pada respons penuh. Dibandingkan sebagai
 * string hasilnya salah -- '9' > '40' bernilai true secara leksikal.
 *
 * Pesan optimistic belum punya seq dan sengaja dilewati: kalau ikut
 * dihitung, kursornya mundur dan kita menarik ulang pesan yang sudah ada.
 */
function seqTertinggi(daftar: Message[]): number | null {
  let maks = -1
  for (const m of daftar) {
    if (m.seq === undefined || m.seq === null) continue
    const n = Number(m.seq)
    if (Number.isFinite(n) && n > maks) maks = n
  }
  return maks < 0 ? null : maks
}

interface ChatState {
  conversations: Conversation[]
  activeId: string | null
  messages: Record<string, Message[]>   // keyed by conversationId
  loadingConvos: boolean
  // null = tidak ada kegagalan. Dibedakan dari daftar kosong: gagal memuat
  // dan benar-benar belum punya percakapan tampak identik tanpa ini.
  convosError: string | null
  loadingMsgs: boolean

  loadConversations: () => Promise<void>
  selectConversation: (id: string) => Promise<void>
  sendText: (body: string, replyToId?: string) => Promise<void>
  sendImage: (file: File, caption?: string) => Promise<void>
  sendFile: (file: File, caption?: string) => Promise<void>
  sendVoice: (blob: Blob, durationMs: number, peaks: number[]) => Promise<void>
  deleteMessage: (conversationId: string, messageId: string) => Promise<void>
  // myId dioper dari komponen, bukan diambil dari auth store, supaya store
  // percakapan tidak perlu bergantung pada store autentikasi.
  // null = sudah diperiksa, memang tidak ada sematan. Dibedakan dari
  // "belum diperiksa" (kunci belum ada) supaya spanduk tidak berkedip.
  pinnedMsg: Record<string, Message | null>
  loadPinned: (conversationId: string) => Promise<void>
  togglePin: (conversationId: string, messageId: string) => Promise<void>
  toggleStar: (conversationId: string, messageId: string) => Promise<void>
  setConvSettings: (
    conversationId: string,
    patch: { favorite?: boolean; mutedUntil?: string | null }
  ) => Promise<void>
  editMessage: (conversationId: string, messageId: string, content: string) => Promise<void>
  toggleReaction: (conversationId: string, messageId: string, emoji: string, myId: string) => Promise<void>
  // Papan klip MILIK APLIKASI. Clipboard sistem operasi tidak sanggup
  // membawa nota suara secara utuh: yang ikut hanya berkas mentah, tanpa
  // durasi, gelombang, maupun jejak asalnya. null = papan klip kosong.
  clipboardMsg: Message | null
  copyMessage: (m: Message | null) => void
  pasteMessage: (conversationId: string) => Promise<void>
  markRead: (conversationId: string, seq: string | number) => void
  readCursors: Record<string, string>  // conversationId -> seq terakhir yg dibaca LAWAN bicara
  _onReceipt: (p: { userId: string; seq: string; conversationId: string }) => void
  // Menyusul pesan yang terlewat selama soket mati. Dipanggil otomatis
  // ketika server mengonfirmasi sambungan; aman dipanggil berulang kali.
  pulihkanPesan: (alasan: string) => Promise<void>
  // Mengirim ulang SATU pesan teks yang ditandai gagal. Dipakai tombol di
  // layar dan pemulihan otomatis. Aman dipanggil pada pesan yang tidak
  // gagal -- ia langsung kembali.
  kirimUlangPesan: (conversationId: string, clientMsgId: string) => Promise<void>
  _onNewMessage: (m: Message) => void
  _onPresence: (p: { userId: string; status: UserStatus }) => void
  _onAck: (p: { clientMsgId: string; id: string; seq: string; conversationId: string }) => void
}

export const useChatStore = create<ChatState>((set, get) => ({
  conversations: [],
  activeId: null,
  messages: {},
  loadingConvos: false,
  convosError: null,
  loadingMsgs: false,
  readCursors: {},
  pinnedMsg: {},
  clipboardMsg: null,

  copyMessage: (m) => set({ clipboardMsg: m }),

  // Salinan dibuat SERVER, bukan dirakit klien. Pesan optimistis dipakai
  // supaya tempelan terasa seketika, lalu DIGANTI oleh respons HTTP: id
  // sementara yang tidak pernah diganti adalah cacat yang dulu membuat
  // sunting dan hapus gagal dengan 404.
  pasteMessage: async (conversationId) => {
    const asal = get().clipboardMsg
    if (!asal) return
    const clientMsgId = nanoid()
    const myId = useAuthStore.getState().user?.id ?? ''
    const optimistik: Message = {
      ...asal,
      id: clientMsgId,
      clientMsgId,
      conversationId,
      senderId: myId,
      seq: undefined,
      editedAt: null,
      pinnedAt: null,
      pinnedBy: null,
      stars: [],
      reactions: [],
      forwardedFromId: asal.forwardedFromId ?? asal.id,
      createdAt: new Date().toISOString()
    }
    set((s) => ({
      messages: {
        ...s.messages,
        [conversationId]: [...(s.messages[conversationId] ?? []), optimistik]
      }
    }))
    try {
      const res = await messagesApi.copy(conversationId, asal.id, clientMsgId)
      const nyata: Message | undefined = res.data?.message
      if (nyata) {
        set((s) => ({
          messages: {
            ...s.messages,
            [conversationId]: (s.messages[conversationId] ?? []).map((m) =>
              m.id === clientMsgId ? nyata : m
            )
          }
        }))
      }
    } catch (e) {
      console.error('[chat] tempel pesan gagal', e)
      set((s) => ({
        messages: {
          ...s.messages,
          [conversationId]: (s.messages[conversationId] ?? []).filter(
            (m) => m.id !== clientMsgId
          )
        }
      }))
    }
  },

  // Kegagalan SEMENTARA tidak ditunggu dengan jeda tebakan -- klien bertanya
  // pada napas server kapan ia siap, lalu mencoba sekali lagi. Galat seperti
  // 403 atau 404 ditampilkan seketika: mengulangnya tidak mengubah apa pun.
  loadConversations: async () => {
    const TRANSIENT = [408, 429, 500, 502, 503, 504]
    const MAX = 3
    set({ loadingConvos: true, convosError: null })
    for (let attempt = 1; attempt <= MAX; attempt++) {
      try {
        const { data } = await conversationsApi.list()
        const list: Conversation[] = data.conversations ?? data ?? []
        set({ conversations: list, loadingConvos: false, convosError: null })
        return
      } catch (err) {
        const ax = err as { response?: { status?: number; data?: { error?: string } }; message?: string }
        const status = ax.response?.status
        // undefined = tidak ada respons sama sekali (offline/DNS/timeout).
        const transient = status === undefined || TRANSIENT.includes(status)
        if (!transient || attempt === MAX) {
          console.error('[chat] loadConversations gagal', err)
          set({
            loadingConvos: false,
            convosError: ax.response?.data?.error ?? ax.message ?? 'Unknown error'
          })
          return
        }
        console.warn(`[chat] muat percakapan gagal (${status ?? 'tanpa respons'}), menunggu napas server`)
        await waitForServer()
      }
    }
  },

  selectConversation: async (id) => {
    set({ activeId: id, loadingMsgs: true })
    try {
      const { data } = await messagesApi.list(id)
      // Bentuk respons /messages belum 100% diverifikasi — coba beberapa
      const msgs: Message[] = data.messages ?? data.data ?? data ?? []
      set((s) => ({ messages: { ...s.messages, [id]: msgs }, loadingMsgs: false }))
    } catch (e) {
      console.error('[chat] load messages gagal', e)
      set({ loadingMsgs: false })
    }
  },

  sendText: async (body, replyToId) => {
    const convId = get().activeId
    if (!convId || !body.trim()) return
    const me = useAuthStore.getState().user
    const clientMsgId = nanoid()

    // Optimistic: tampil dulu sebelum server balas
    const optimistic: Message = {
      id: clientMsgId,
      conversationId: convId,
      senderId: me?.id ?? '',
      sender: me ?? undefined,
      type: 'TEXT',
      body,
      clientMsgId,
      replyToId: replyToId ?? null,
      createdAt: new Date().toISOString()
    }
    set((s) => ({
      messages: { ...s.messages, [convId]: [...(s.messages[convId] ?? []), optimistic] }
    }))

    try {
      const res = await messagesApi.send(
        convId,
        body,
        clientMsgId,
        replyToId ? { replyToId } : undefined
      )
      // Jawaban HTTP SUDAH memuat pesan lengkap berikut id dan seq dari server.
      // Sebelumnya id asli hanya ditunggu dari ack WebSocket, dan bila soket
      // berkedip di antara kirim dan ack, bubble menyimpan id sementara buatan
      // klien SELAMANYA -- setiap tindakan yang memakai id itu (sunting, hapus)
      // lalu dijawab 404 oleh server. Ack tetap dibiarkan: ia menulis nilai
      // yang sama, jadi idempoten.
      const saved = res.data?.message as Message | undefined
      if (saved) {
        set((s) => ({
          messages: {
            ...s.messages,
            [convId]: (s.messages[convId] ?? []).map((m) =>
              m.clientMsgId === clientMsgId ? { ...m, ...saved } : m
            )
          }
        }))
      }
    } catch (e) {
      console.error('[chat] sendText gagal', e)
      // Gelembungnya DIPERTAHANKAN tapi ditandai. Membuangnya seperti
      // sendImage akan menghilangkan teks yang sudah diketik pengguna --
      // gambar masih ada di perangkat dan bisa dipilih ulang, kalimat yang
      // sudah hilang tidak. Penanda ini yang dibaca ChatArea untuk mengganti
      // centang dengan tombol coba lagi, dan yang dicari pulihkanPesan saat
      // soket hidup kembali.
      set((s) => ({
        messages: {
          ...s.messages,
          [convId]: (s.messages[convId] ?? []).map((m) =>
            m.clientMsgId === clientMsgId ? { ...m, _gagal: true } : m
          )
        }
      }))
    }
  },

  // Sengaja meniru sendImage baris demi baris, bukan menyatukan keduanya:
  // pesan optimistis, clientMsgId, dan pembuangan saat gagal sudah terbukti
  // di jalur gambar. Menyatukannya sekarang berarti mempertaruhkan jalur
  // yang sudah dipakai karyawan demi kerapian yang belum tentu terpakai.
  sendVoice: async (blob, durationMs, peaks) => {
    const convId = get().activeId
    if (!convId) return
    const me = useAuthStore.getState().user
    const clientMsgId = nanoid()
    const optimistic: Message = {
      id: clientMsgId,
      conversationId: convId,
      senderId: me?.id ?? '',
      sender: me ?? undefined,
      type: 'AUDIO',
      body: '',
      clientMsgId,
      createdAt: new Date().toISOString(),
      attachments: [{
        id: clientMsgId,
        messageId: clientMsgId,
        storageKey: '',
        fileName: 'voice.webm',
        mimeType: blob.type || 'audio/webm',
        sizeBytes: blob.size,
        durationMs,
        waveformPeaks: peaks,
        createdAt: new Date().toISOString(),
      } as Attachment & { _localUrl?: string }]
    }
    set((s) => ({
      messages: { ...s.messages, [convId]: [...(s.messages[convId] ?? []), optimistic] }
    }))
    try {
      const uploaded = await attachmentsApi.uploadVoice(convId, blob)
      // peaks TIDAK datang dari server -- server hanya mengembalikan durasi.
      // Peaks dihitung saat merekam dan hanya ada di sini.
      await messagesApi.send(convId, '', clientMsgId, {
        type: 'AUDIO',
        attachments: [{ ...uploaded, waveformPeaks: peaks }]
      })
    } catch (e) {
      console.error('[chat] sendVoice gagal', e)
      set((s) => ({
        messages: {
          ...s.messages,
          [convId]: (s.messages[convId] ?? []).filter((m) => m.clientMsgId !== clientMsgId)
        }
      }))
      const ax = e as { response?: { data?: { error?: string } }; message?: string }
      const detail = ax.response?.data?.error ?? ax.message ?? 'Unknown error'
      alert(`Failed to send voice message: ${detail}`)
    }
  },
  sendImage: async (file, caption) => {
    const convId = get().activeId
    if (!convId) return
    const me = useAuthStore.getState().user
    const clientMsgId = nanoid()

    // Optimistic: tampilkan placeholder lokal (blob URL) sebelum upload selesai —
    // mirip pola Telegram: gambar langsung kelihatan, status "mengirim" implisit.
    const localUrl = URL.createObjectURL(file)
    const optimistic: Message = {
      id: clientMsgId,
      conversationId: convId,
      senderId: me?.id ?? '',
      sender: me ?? undefined,
      type: 'IMAGE',
      body: caption ?? '',
      clientMsgId,
      createdAt: new Date().toISOString(),
      attachments: [{
        id: clientMsgId,
        messageId: clientMsgId,
        storageKey: '',
        fileName: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        createdAt: new Date().toISOString(),
        // field tambahan non-standar untuk preview lokal, dibaca komponen AttachmentImage
        // sebelum attachment asli (dgn id server) tersedia
        _localUrl: localUrl
      } as Attachment & { _localUrl?: string }]
    }
    set((s) => ({
      messages: { ...s.messages, [convId]: [...(s.messages[convId] ?? []), optimistic] }
    }))

    try {
      const uploaded = await attachmentsApi.upload(convId, file)
      await messagesApi.send(convId, caption ?? '', clientMsgId, {
        type: 'IMAGE',
        attachments: [uploaded]
      })
      // Pesan asli akan masuk via WS new_message/ack; revoke blob lokal setelah delay
      // singkat agar tidak revoke sebelum re-render sempat pindah ke URL asli.
      setTimeout(() => URL.revokeObjectURL(localUrl), 5000)
    } catch (e) {
      console.error('[chat] sendImage gagal', e)
      // Unggahan gagal -> BUANG pesan optimistisnya. Kalau dibiarkan, pengirim
      // melihat gambar lengkap dengan centang dan yakin terkirim, padahal
      // penerima tidak pernah menerimanya. Kegagalan yang menyamar sebagai
      // keberhasilan lebih buruk daripada kegagalan yang terang-terangan.
      URL.revokeObjectURL(localUrl)
      set((s) => ({
        messages: {
          ...s.messages,
          [convId]: (s.messages[convId] ?? []).filter((m) => m.clientMsgId !== clientMsgId)
        }
      }))
      // Tampilkan alasan dari server (mis. MIME ditolak), bukan pesan generik --
      // pengguna perlu tahu apakah ini soal format, ukuran, atau jaringan.
      const ax = e as { response?: { data?: { error?: string } }; message?: string }
      const detail = ax.response?.data?.error ?? ax.message ?? 'Unknown error'
      alert(`Failed to send image: ${detail}`)
    }
  },
  sendFile: async (file, caption) => {
    const convId = get().activeId
    if (!convId) return
    const me = useAuthStore.getState().user
    const clientMsgId = nanoid()

    // Beda dari sendImage hanya pada pratinjau: dokumen tidak punya blob URL
    // lokal, jadi tidak ada createObjectURL maupun revokeObjectURL. Sisanya
    // sengaja ditiru baris demi baris sesuai konvensi di baris 218 -- pesan
    // optimistis, clientMsgId, dan pembuangan saat gagal sudah terbukti di
    // jalur gambar dan dipakai karyawan setiap hari.
    const optimistic: Message = {
      id: clientMsgId,
      conversationId: convId,
      senderId: me?.id ?? '',
      sender: me ?? undefined,
      type: 'FILE',
      body: caption ?? '',
      clientMsgId,
      createdAt: new Date().toISOString(),
      attachments: [{
        id: clientMsgId,
        messageId: clientMsgId,
        storageKey: '',
        fileName: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        createdAt: new Date().toISOString()
      } as Attachment]
    }
    set((s) => ({
      messages: { ...s.messages, [convId]: [...(s.messages[convId] ?? []), optimistic] }
    }))

    try {
      const uploaded = await attachmentsApi.upload(convId, file)
      await messagesApi.send(convId, caption ?? '', clientMsgId, {
        type: 'FILE',
        attachments: [uploaded]
      })
    } catch (e) {
      console.error('[chat] sendFile gagal', e)
      // Sama seperti jalur gambar: unggahan gagal -> pesan optimistis DIBUANG.
      // Kegagalan yang menyamar sebagai keberhasilan lebih buruk daripada
      // kegagalan yang terang-terangan.
      set((s) => ({
        messages: {
          ...s.messages,
          [convId]: (s.messages[convId] ?? []).filter((m) => m.clientMsgId !== clientMsgId)
        }
      }))
      const ax = e as { response?: { data?: { error?: string } }; message?: string }
      const detail = ax.response?.data?.error ?? ax.message ?? 'Unknown error'
      alert(`Failed to send file: ${detail}`)
    }
  },

  markRead: (conversationId, seq) => {
    wsService.markRead(conversationId, seq)
    // Kursor baca KITA dimajukan di lokal juga. Sebelumnya markRead hanya
    // mengirim ke server, sehingga lastReadSeq pada objek percakapan tidak
    // pernah berubah sampai GET /conversations dijalankan ulang -- badge
    // belum dibaca tetap menyala walau percakapannya sedang dibuka dan
    // sudah dibaca. readCursors tidak bisa dipakai untuk ini: ia menyimpan
    // posisi baca LAWAN bicara, bukan posisi baca kita.
    set((s) => ({
      conversations: s.conversations.map((c) => {
        if (c.id !== conversationId) return c
        const baru = Number(seq)
        const lama = Number(c.lastReadSeq ?? 0)
        // Tidak pernah mundur: pesan lama yang kebetulan dirender ulang tidak
        // boleh menarik kursor ke belakang dan memunculkan badge palsu.
        if (!Number.isFinite(baru) || baru <= lama) return c
        return { ...c, lastReadSeq: String(baru) }
      })
    }))
  },

  _onReceipt: (p) => {
    set((s) => ({
      readCursors: { ...s.readCursors, [p.conversationId]: p.seq }
    }))
  },

  deleteMessage: async (conversationId, messageId) => {
    await messagesApi.delete(conversationId, messageId)
    set((s) => ({
      messages: {
        ...s.messages,
        [conversationId]: (s.messages[conversationId] ?? []).filter((m) => m.id !== messageId)
      }
    }))
  },

  // Tanpa optimistik, dan itu disengaja: server yang memutuskan apakah
  // jendela 15 menit masih terbuka. Menampilkan teks baru lebih dulu lalu
  // menariknya kembali saat server menolak jauh lebih membingungkan
  // daripada jeda seperseratus detik.
  editMessage: async (conversationId, messageId, content) => {
    const res = await messagesApi.edit(conversationId, messageId, content)
    const updated = res.data.message as Message
    set((s) => ({
      messages: {
        ...s.messages,
        [conversationId]: (s.messages[conversationId] ?? []).map((m) =>
          m.id === messageId ? { ...m, ...updated } : m
        )
      },
      conversations: s.conversations.map((c) =>
        c.lastMessage && c.lastMessage.id === messageId
          ? { ...c, lastMessage: { ...c.lastMessage, ...updated } }
          : c
      )
    }))
  },

  // Optimistik: bisu dan favorit tidak mengubah data siapa pun selain kita,
  // jadi menunggu server hanya menambah jeda tanpa menambah keamanan.
  setConvSettings: async (conversationId, patch) => {
    let sebelum: Conversation[] = []
    set((s) => {
      sebelum = s.conversations
      return {
        conversations: s.conversations.map((c) =>
          c.id === conversationId ? { ...c, ...patch } : c
        )
      }
    })
    try {
      await conversationsApi.updateSettings(conversationId, patch)
    } catch (e) {
      console.error('[chat] setelan percakapan gagal', e)
      set({ conversations: sebelum })
    }
  },

  loadPinned: async (conversationId) => {
    try {
      const { data } = await messagesApi.pinned(conversationId)
      set((s) => ({
        pinnedMsg: { ...s.pinnedMsg, [conversationId]: data.message ?? null }
      }))
    } catch (e) {
      console.error('[chat] gagal memuat sematan', e)
    }
  },

  // Kebenarannya diambil ULANG dari server, bukan ditebak: menyematkan satu
  // pesan otomatis melepas sematan sebelumnya, dan menebak dua perubahan
  // sekaligus lebih rawan daripada satu permintaan kecil.
  togglePin: async (conversationId, messageId) => {
    try {
      await messagesApi.pin(conversationId, messageId)
    } catch (e) {
      const ax = e as { response?: { data?: { error?: string } } }
      alert(ax.response?.data?.error ?? 'Failed to pin message')
    }
    await get().loadPinned(conversationId)
  },

  // Optimistik, dan aman: bintang tidak terlihat siapa pun selain kita, jadi
  // tidak ada yang bisa salah paham kalau ia sempat menyala sesaat lalu
  // dikembalikan karena permintaannya gagal.
  toggleStar: async (conversationId, messageId) => {
    const ubah = (list: Message[]): Message[] =>
      list.map((m) => {
        if (m.id !== messageId) return m
        const ada = (m.stars?.length ?? 0) > 0
        return { ...m, stars: ada ? [] : [{ id: 'tmp-' + Date.now() }] }
      })
    let sebelum: Message[] = []
    set((s) => {
      sebelum = s.messages[conversationId] ?? []
      return { messages: { ...s.messages, [conversationId]: ubah(sebelum) } }
    })
    try {
      await messagesApi.star(conversationId, messageId)
    } catch (e) {
      console.error('[chat] bintang gagal, dikembalikan', e)
      set((s) => ({ messages: { ...s.messages, [conversationId]: sebelum } }))
    }
  },

  // Toggle optimistik. Reaksi terlalu sering dipakai untuk menunggu satu
  // perjalanan jaringan tiap kali, jadi emoji menyala seketika dan keadaan
  // lama disimpan supaya bisa dikembalikan bila permintaannya gagal.
  toggleReaction: async (conversationId, messageId, emoji, myId) => {
    const apply = (list: Message[]): Message[] =>
      list.map((m) => {
        if (m.id !== messageId) return m
        const rs = m.reactions ?? []
        const punyaku = rs.find((r) => r.userId === myId && r.emoji === emoji)
        return {
          ...m,
          reactions: punyaku
            ? rs.filter((r) => r !== punyaku)
            : [
                ...rs,
                { id: 'tmp-' + Date.now(), messageId, userId: myId, emoji, createdAt: new Date().toISOString() }
              ]
        }
      })
    let sebelum: Message[] = []
    set((s) => {
      sebelum = s.messages[conversationId] ?? []
      return { messages: { ...s.messages, [conversationId]: apply(sebelum) } }
    })
    try {
      await messagesApi.react(conversationId, messageId, emoji)
    } catch (e) {
      console.error('[chat] reaksi gagal, dikembalikan', e)
      set((s) => ({ messages: { ...s.messages, [conversationId]: sebelum } }))
    }
  },

  kirimUlangPesan: async (conversationId, clientMsgId) => {
    const pesan = (get().messages[conversationId] ?? []).find(
      (m) => m.clientMsgId === clientMsgId
    )
    // Hanya pesan teks yang ditandai gagal. Lampiran tidak ikut: mengirim
    // ulang unggahan menuntut objek File yang tidak kita simpan.
    if (!pesan || !pesan._gagal || pesan.type !== 'TEXT') return

    // Tanda dilepas lebih dulu supaya tombolnya berubah jadi "mengirim"
    // selama percobaan berlangsung, bukan tetap merah lalu tiba-tiba hijau.
    set((s) => ({
      messages: {
        ...s.messages,
        [conversationId]: (s.messages[conversationId] ?? []).map((m) =>
          m.clientMsgId === clientMsgId ? { ...m, _gagal: false } : m
        )
      }
    }))

    try {
      const res = await messagesApi.send(
        conversationId,
        pesan.body ?? '',
        clientMsgId,
        pesan.replyToId ? { replyToId: pesan.replyToId } : undefined
      )
      // clientMsgId yang sama dengan percobaan pertama. Server memakai
      // @@unique([conversationId, clientMsgId]) dan stored procedure
      // send_message() mengembalikan seq yang sudah ada bila pesannya
      // ternyata SUDAH masuk -- jadi percobaan ulang tidak bisa menggandakan
      // pesan, bahkan bila kegagalan sebelumnya terjadi setelah server
      // menyimpannya.
      const saved = res.data?.message as Message | undefined
      if (saved) {
        set((s) => ({
          messages: {
            ...s.messages,
            [conversationId]: (s.messages[conversationId] ?? []).map((m) =>
              m.clientMsgId === clientMsgId ? { ...m, ...saved, _gagal: false } : m
            )
          }
        }))
      }
      console.info(`[kirim-ulang] berhasil: ${clientMsgId}`)
    } catch (e) {
      console.error('[kirim-ulang] masih gagal', e)
      set((s) => ({
        messages: {
          ...s.messages,
          [conversationId]: (s.messages[conversationId] ?? []).map((m) =>
            m.clientMsgId === clientMsgId ? { ...m, _gagal: true } : m
          )
        }
      }))
    }
  },

  pulihkanPesan: async (alasan) => {
    if (pulihSedangJalan) {
      console.debug(`[catch-up] (${alasan}) dilewati: masih berjalan`)
      return
    }
    if (Date.now() - pulihSelesaiAt < PULIH_JEDA_MIN_MS) {
      console.debug(`[catch-up] (${alasan}) dilewati: baru saja berjalan`)
      return
    }
    // Saat boot belum ada apa pun di layar; pemuatan awal yang mengurusnya.
    // Tanpa penjaga ini, sambungan pertama memicu satu panggilan daftar
    // percakapan yang mubazir di tiap kali aplikasi dibuka.
    if (get().conversations.length === 0) {
      console.debug(`[catch-up] (${alasan}) dilewati: percakapan belum dimuat`)
      return
    }

    pulihSedangJalan = true
    const mulai = Date.now()
    let totalSusulan = 0
    try {
      // Sidebar lebih dulu: badge, pratinjau, dan percakapan BARU yang
      // dibuat orang lain selama kita putus. loadConversations sudah punya
      // retry + napas server sendiri.
      await get().loadConversations()

      // Hanya percakapan yang pesannya sudah ada di memori. Sisanya sembuh
      // sendiri saat dibuka, karena selectConversation memuat penuh.
      const ids = Object.keys(get().messages)
      for (const convId of ids) {
        let kursor = seqTertinggi(get().messages[convId] ?? [])
        if (kursor === null) continue // tidak ada jangkar; biarkan dimuat saat dibuka

        try {
          for (let halaman = 0; halaman < PULIH_MAX_HALAMAN; halaman++) {
            const { data } = await messagesApi.list(convId, {
              afterSeq: String(kursor),
              limit: PULIH_UKURAN_HALAMAN
            })
            const susulan: Message[] = data.messages ?? data.data ?? []
            if (susulan.length === 0) break

            // Lewat _onNewMessage, BUKAN set() sendiri: ia sudah idempoten
            // (dedupe id/clientMsgId, kembali apa adanya bila tak berubah)
            // sekaligus mengurus pinnedMsg, lastMessage, lastMessageAt, dan
            // urutan sidebar. Jalur penggabungan kedua pasti lama-lama
            // berbeda perilaku dari yang pertama.
            for (const m of susulan) get()._onNewMessage(m)
            totalSusulan += susulan.length

            if (!data.hasMore) break

            const lanjut = seqTertinggi(susulan)
            if (lanjut === null || lanjut <= kursor) {
              // Kursor tidak maju: server mengembalikan sesuatu yang tidak
              // kita duga. Berhenti -- perulangan tak terhingga jauh lebih
              // buruk daripada beberapa pesan yang tertunda sampai
              // percakapannya dibuka.
              console.warn(`[catch-up] kursor tidak maju di ${convId}, berhenti`)
              break
            }
            kursor = lanjut

            if (halaman === PULIH_MAX_HALAMAN - 1) {
              console.warn(
                `[catch-up] ${convId} masih bersisa setelah ${PULIH_MAX_HALAMAN} halaman; sisanya dimuat saat percakapan dibuka`
              )
            }
          }
        } catch (e) {
          // Satu percakapan gagal tidak boleh menggugurkan yang lain.
          console.error(`[catch-up] gagal pada ${convId}`, e)
        }
      }

      // Arah KELUAR. Pesan yang gagal terkirim saat jaringan putus dicoba
      // lagi di sini, bukan lewat timer tersendiri, supaya pemulihan masuk
      // dan keluar punya satu pintu dan satu pemicu yang sama. Dua mekanisme
      // pemulihan yang terpisah pasti lama-lama tidak sepakat -- itu persis
      // yang terjadi pada cb_A dan cb_B.
      const gagalKeluar: Array<{ convId: string; clientMsgId: string }> = []
      for (const [convId, daftar] of Object.entries(get().messages)) {
        for (const m of daftar) {
          if (m._gagal && m.clientMsgId && m.type === 'TEXT') {
            gagalKeluar.push({ convId, clientMsgId: m.clientMsgId })
          }
        }
      }
      const akanDiulang = gagalKeluar.slice(0, PULIH_MAX_KIRIM_ULANG)
      for (const g of akanDiulang) {
        await get().kirimUlangPesan(g.convId, g.clientMsgId)
      }
      if (gagalKeluar.length > akanDiulang.length) {
        console.warn(
          `[kirim-ulang] ${gagalKeluar.length - akanDiulang.length} pesan menunggu pemulihan berikutnya`
        )
      }

      console.info(
        `[catch-up] (${alasan}) selesai: ${totalSusulan} pesan susulan, ${akanDiulang.length} kirim ulang, ${ids.length} percakapan, ${Date.now() - mulai}ms`
      )
    } catch (e) {
      console.error(`[catch-up] (${alasan}) gagal`, e)
    } finally {
      pulihSedangJalan = false
      pulihSelesaiAt = Date.now()
    }
  },

  _onNewMessage: (m) => {
    set((s) => {
      const existing = s.messages[m.conversationId] ?? []
      const idx = existing.findIndex(
        (x) => x.id === m.id || (!!m.clientMsgId && x.clientMsgId === m.clientMsgId)
      )
      if (idx !== -1) {
        // Pesan ini SUDAH ada. Dulu di sini state dikembalikan apa adanya,
        // yang benar untuk duplikat -- tapi juga membuang satu-satunya jalur
        // yang dipakai hasil SUNTINGAN, sehingga teks baru tidak pernah
        // sampai ke layar penerima sampai ia memuat ulang percakapan.
        // Sekarang isinya diperbarui di tempat, dan percakapannya sengaja
        // TIDAK dinaikkan ke atas: menyunting pesan lama bukan aktivitas baru.
        const lama = existing[idx]
        // Reaksi tidak menyentuh body maupun editedAt, jadi membandingkan dua
        // kolom itu saja akan MEMBUANG siaran reaksi. Kumpulan id reaksi yang
        // diurutkan menangkap penambahan, penghapusan, dan pertukaran emoji
        // sekaligus -- termasuk id sementara milik reaksi optimistik kita
        // sendiri, yang memang harus digantikan oleh kebenaran dari server.
        const sidikReaksi = (r?: { id: string }[]): string =>
          (r ?? []).map((x) => x.id).sort().join(',')
        if (
          lama.body === m.body &&
          lama.editedAt === m.editedAt &&
          lama.pinnedAt === m.pinnedAt &&
          sidikReaksi(lama.reactions) === sidikReaksi(m.reactions)
        ) {
          return s
        }
        const updated = [...existing]
        updated[idx] = { ...lama, ...m }
        // Sematan terbawa di pesan yang sama, jadi spanduknya diperbarui dari
        // sini juga -- termasuk saat sematan LAMA dilepas, yang datang sebagai
        // siaran terpisah beberapa milidetik sebelum yang baru.
        const pin = { ...s.pinnedMsg }
        if (m.pinnedAt) pin[m.conversationId] = { ...lama, ...m }
        else if (pin[m.conversationId]?.id === m.id) pin[m.conversationId] = null
        return {
          messages: { ...s.messages, [m.conversationId]: updated },
          pinnedMsg: pin,
          conversations: s.conversations.map((c) =>
            c.lastMessage && c.lastMessage.id === m.id
              ? { ...c, lastMessage: { ...c.lastMessage, ...m } }
              : c
          )
        }
      }

      // Preview sidebar: set lastMessage + naikkan percakapan ke atas,
      // supaya daftar ikut hidup tanpa reload (perilaku Telegram).
      const i = s.conversations.findIndex((c) => c.id === m.conversationId)
      let convos = s.conversations
      if (i !== -1) {
        // lastMessageAt IKUT dimajukan. Sidebar membaca lastMessageAt lebih dulu
        // (lastMessage.createdAt hanya cadangan), jadi tanpa baris ini pratinjau
        // dan badge ikut baru sementara jamnya tertinggal di pemuatan terakhir --
        // pesan yang baru saja masuk terbaca "Yesterday".
        const naik = { ...convos[i], lastMessage: m, lastMessageAt: m.createdAt }
        convos = [naik, ...convos.slice(0, i), ...convos.slice(i + 1)]
      }

      return {
        messages: { ...s.messages, [m.conversationId]: [...existing, m] },
        conversations: convos
      }
    })
  },

  // Presence: backend publish { userId, status } ke channel 'presence' saat
  // WS connect / set-status / disconnect. Update status partner di daftar
  // percakapan; kalau yang berubah diri sendiri, update juga auth store.
  _onPresence: (p) => {
    set((s) => ({
      conversations: s.conversations.map((c) => ({
        ...c,
        members: c.members.map((mem) =>
          mem.userId === p.userId ? { ...mem, user: { ...mem.user, status: p.status } } : mem
        )
      }))
    }))
    const auth = useAuthStore.getState()
    if (auth.user?.id === p.userId) {
      useAuthStore.setState({ user: { ...auth.user, status: p.status } })
    }
  },

  _onAck: (p) => {
    let wasImage = false
    set((s) => {
      const list = s.messages[p.conversationId] ?? []
      const updated = list.map((m) => {
        if (m.clientMsgId !== p.clientMsgId) return m
        // Pesan dgn attachment optimistic (id UUID lokal, BUKAN cuid server)
        // butuh re-fetch agar attachment.id jadi valid utk endpoint R3.
        if (m.attachments && m.attachments.length > 0) wasImage = true
        return { ...m, id: p.id, seq: p.seq }
      })
      // Server MENGECUALIKAN pengirim dari siaran NEW_MESSAGE, jadi _onNewMessage
      // tidak pernah berjalan untuk pesan kita sendiri. Tanpa blok ini, baris
      // sidebar milik pengirim tidak naik ke atas, pratinjaunya tidak berubah,
      // dan jamnya tetap seperti pemuatan terakhir -- pesan yang baru saja
      // DIKIRIM pun terbaca "Yesterday" di layar pengirimnya sendiri.
      //
      // Pesannya dicari kembali dari hasil map, bukan ditangkap lewat variabel
      // di luar callback: penyempitan tipe pada variabel yang ditulis di dalam
      // closure gampang berbalik menyusahkan tanpa memberi manfaat apa pun.
      const kirim = updated.find((m) => m.clientMsgId === p.clientMsgId)
      let convos = s.conversations
      if (kirim) {
        const idx = convos.findIndex((c) => c.id === p.conversationId)
        if (idx !== -1) {
          const naik = {
            ...convos[idx],
            lastMessage: kirim,
            lastMessageAt: kirim.createdAt
          }
          convos = [naik, ...convos.slice(0, idx), ...convos.slice(idx + 1)]
        }
      }
      return {
        messages: { ...s.messages, [p.conversationId]: updated },
        conversations: convos
      }
    })

    // Pesan teks biasa: cukup id+seq di atas, tidak perlu re-fetch (murah, cepat).
    // Pesan ber-attachment: id+seq pesan sudah benar, TAPI attachments[] masih
    // bawa entri optimistic (id UUID lokal + _localUrl blob yang akan invalid
    // setelah reload). Re-fetch list sekali untuk dapat attachments[] asli
    // dari server (id cuid() valid utk endpoint R3 /attachments/file/:id).
    if (wasImage) {
      messagesApi.list(p.conversationId).then(({ data }) => {
        const fresh: Message[] = data.messages ?? data.data ?? data ?? []
        set((s) => {
          const current = s.messages[p.conversationId] ?? []
          const merged = current.map((m) => {
            if (m.id !== p.id) return m
            const serverVersion = fresh.find((f) => f.id === p.id)
            return serverVersion ?? m
          })
          return { messages: { ...s.messages, [p.conversationId]: merged } }
        })
      }).catch((e) => console.error('[chat] re-fetch setelah ack gambar gagal', e))
    }
  }
}))

// Wire WS events sekali (modul-level)
// Soket baru hidup -> susul yang terlewat.
//
// Dipicu oleh 'connected' yang DIKIRIM SERVER setelah token diterima
// (ws.handler.ts), bukan oleh onopen. Jabat tangan yang selesai belum
// berarti sesinya sah: server masih bisa menutup soket sedetik kemudian
// dengan 4001. Menunggu 'connected' berarti catch-up hanya jalan ketika
// sambungannya benar-benar bisa dipakai.
wsService.on('connected', () => {
  void useChatStore.getState().pulihkanPesan('ws-connected')
})
wsService.on('new_message', (p) => useChatStore.getState()._onNewMessage(p as Message))
wsService.on('presence', (p) =>
  useChatStore.getState()._onPresence(p as { userId: string; status: UserStatus })
)
wsService.on('message_ack', (p) =>
  useChatStore.getState()._onAck(p as { clientMsgId: string; id: string; seq: string; conversationId: string })
)
wsService.on('receipt', (p) =>
  useChatStore.getState()._onReceipt(p as { userId: string; seq: string; conversationId: string })
)

// ──────────────────────────────────────────────────────────────────
// P7 — kosongkan state chat begitu sesi berakhir.
//
// Tanpa ini, logout lalu login sebagai orang lain di jendela yang sama
// meninggalkan percakapan dan pesan pengguna sebelumnya di layar, dan
// konsol dipenuhi 403 karena komponen terus meminta data yang bukan
// miliknya lagi. Sejak peran PASIEN hidup, itu berarti percakapan satu
// pasien terlihat oleh pasien berikutnya yang memakai perangkat sama.
//
// Dipasang sebagai LANGGANAN ke auth.store, bukan panggilan dari dalam
// logout(). Dua alasannya:
//   1. auth.store tidak perlu mengimpor chat.store. chat.store sudah
//      mengimpor auth.store, jadi impor balik akan melingkar.
//   2. Satu langganan menangkap SEMUA jalur keluar sekaligus, termasuk
//      hardLogout() di api.service.ts yang tidak melewati logout().
//
// Nilai di bawah disalin persis dari state awal create<ChatState>.
// Skrip penambal memeriksa kesembilan field itu masih ada sebelum menulis.
function _resetStateChat(): void {
  useChatStore.setState({
    conversations: [],
    activeId: null,
    messages: {},
    loadingConvos: false,
    convosError: null,
    loadingMsgs: false,
    readCursors: {},
    pinnedMsg: {},
    clipboardMsg: null
  })
}

let _masukSebelumnya = useAuthStore.getState().isAuthenticated
useAuthStore.subscribe(() => {
  const masuk = useAuthStore.getState().isAuthenticated
  if (_masukSebelumnya && !masuk) _resetStateChat()
  _masukSebelumnya = masuk
})

// Jaring kedua. Bila suatu hari ada jalur keluar yang tidak menyentuh
// isAuthenticated, peristiwa yang sudah dipakai api.service.ts tetap
// menangkapnya. removeEventListener lebih dulu supaya tidak menumpuk
// saat HMR memuat ulang modul ini.
if (typeof window !== 'undefined') {
  window.removeEventListener('bsi:logout', _resetStateChat)
  window.addEventListener('bsi:logout', _resetStateChat)
}
