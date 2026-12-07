// FileExplorerPage — menelusuri berkas yang dihasilkan server.
//
// Dua tab:
//   Backups        daftar isi /app/backend/backups: dump .sql dan
//                  arsip teks percakapan .txt
//   Object storage MinIO lewat /api/files -- backendnya commit aa4a693,
//                  ditulis ulang 7 Des 2026 sesudah versi 22 September
//                  hilang bersama suntingan yang tidak pernah masuk Git.
//                  HANYA BACA: tanpa hapus, unggah, ganti nama, pratinjau.
//
// Berkas MinIO DIALIRKAN lewat API, bukan diberikan sebagai presigned URL.
// s3Public menunjuk host yang tidak punya blok lokasi nginx sama sekali dan
// MinIO mengikat 127.0.0.1 saja, jadi presigned akan terbit rapi lalu gagal
// dimuat -- fitur yang kelihatan selesai padahal tidak.
//
// Cara menyimpan blob DISALIN dari DbAdminPage.handleDownload:
// URL.createObjectURL, <a download>, revokeObjectURL. Itu jalur yang
// sudah terbukti jalan di Electron, web, dan Android untuk backup, dan
// mengarang jalur lain (window.api.saveFileAs, simpanKeFolderWeb)
// berarti salah satu dari ketiganya diam-diam tidak berfungsi.
//
// SENGAJA TIDAK ADA DI SINI: Restore dan "Backup sekarang". Keduanya
// tetap hanya di DB Admin. Halaman ini membaca dan mengunduh, titik.

import { useEffect, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { dbAdminApi, filesApi } from '../../services/api.service'
import { useAuthStore } from '../../stores/auth.store'

type Tab = 'backup' | 'objek'
type Saring = 'semua' | 'sql' | 'txt'

interface BackupEntry {
  filename: string
  sizeBytes: number
  createdAt: string
}

// Bentuk balasan /api/files, menyalin bentuk yang dikembalikan
// files.routes.ts commit aa4a693 -- bukan karangan.
interface BucketEntry {
  name: string
  label: string
}

interface ObjectEntry {
  key: string
  size: number
  lastModified: string | null
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export default function FileExplorerPage() {
  const navigate = useNavigate()
  const me = useAuthStore((s) => s.user)
  const isModerator = me?.accountType === 'MODERATOR'
  const [backups, setBackups] = useState<BackupEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('backup')
  const [saring, setSaring] = useState<Saring>('semua')
  const [buckets, setBuckets] = useState<BucketEntry[]>([])
  const [bucket, setBucket] = useState<string>('')
  const [prefix, setPrefix] = useState<string>('')
  const [folders, setFolders] = useState<string[]>([])
  const [objects, setObjects] = useState<ObjectEntry[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loadingObjek, setLoadingObjek] = useState(false)

  const load = async () => {
    setLoading(true)
    setError(null)
    try {
      const { data } = await dbAdminApi.listBackups()
      setBackups(data.backups)
    } catch {
      setError('Failed to load the backup list.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [])

  // Disalin dari DbAdminPage.handleDownload, tanpa perubahan apa pun.
  const handleDownload = async (filename: string) => {
    try {
      const blob = await dbAdminApi.downloadBackup(filename)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch {
      setError('Failed to download the file.')
    }
  }

  // Daftar bucket dimuat saat tab Object storage PERTAMA dibuka, bukan
  // di useEffect awal. Halaman ini paling sering dibuka untuk tab
  // Backups, dan memanggil /api/files di sana berarti satu permintaan
  // yang tidak pernah dipakai.
  const loadBuckets = async () => {
    try {
      const { data } = await filesApi.listBuckets()
      const daftar: BucketEntry[] = data
      setBuckets(daftar)
      if (daftar.length > 0) setBucket(daftar[0].name)
    } catch {
      setError('Failed to load the bucket list.')
    }
  }

  // cursor null = muat dari awal. cursor berisi = tambahkan ke bawah.
  // Server mengembalikan prefixes pada SETIAP halaman, jadi saat
  // menambah keduanya ikut ditambah -- menggantinya akan membuat folder
  // yang sudah tampil hilang begitu "Load more" ditekan.
  const loadObjects = async (b: string, p: string, c: string | null) => {
    if (!b) return
    setLoadingObjek(true)
    setError(null)
    try {
      const { data } = await filesApi.listObjects(b, p, c)
      const folderBaru: string[] = data.prefixes
      const objekBaru: ObjectEntry[] = data.objects
      if (c) {
        setFolders((lama) => lama.concat(folderBaru))
        setObjects((lama) => lama.concat(objekBaru))
      } else {
        setFolders(folderBaru)
        setObjects(objekBaru)
      }
      setCursor(data.cursor)
    } catch {
      setError('Failed to list the bucket contents.')
    } finally {
      setLoadingObjek(false)
    }
  }

  useEffect(() => {
    if (tab === 'objek' && buckets.length === 0) loadBuckets()
  }, [tab])

  // Ganti bucket atau pindah folder = muat dari awal, cursor dibuang.
  useEffect(() => {
    if (tab === 'objek' && bucket) loadObjects(bucket, prefix, null)
  }, [tab, bucket, prefix])

  // Bentuknya disalin dari handleDownload di atas: URL.createObjectURL,
  // <a download>, revokeObjectURL. Jalur itu sudah terbukti jalan di
  // Electron, web, dan Android.
  const handleDownloadObject = async (key: string) => {
    try {
      const blob = await filesApi.downloadObject(bucket, key)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = key.split('/').pop() || 'download'
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch {
      setError('Failed to download the file.')
    }
  }

  // "attachments / voice / 2026" -- tiap bagian bisa diklik untuk naik.
  const bagianPrefix = prefix.split('/').filter(Boolean)
  const naikKe = (i: number) => setPrefix(bagianPrefix.slice(0, i + 1).join('/') + '/')

  // Penyaringan di sisi klien saja. Server tetap mengembalikan semuanya;
  // ini cuma menyembunyikan baris, bukan membatasi hak.
  const terlihat = backups.filter((b) => {
    if (saring === 'sql') return b.filename.endsWith('.sql')
    if (saring === 'txt') return b.filename.endsWith('.txt')
    return true
  })

  const jumlah = {
    sql: backups.filter((b) => b.filename.endsWith('.sql')).length,
    txt: backups.filter((b) => b.filename.endsWith('.txt')).length
  }

  if (!isModerator) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="text-center">
          <p className="text-gray-600">This page is for moderators only.</p>
          <button onClick={() => navigate({ to: '/' })} className="mt-2 px-4 py-2 bg-[#4aa3df] text-white rounded-lg text-sm">Back to chat</button>
        </div>
      </div>
    )
  }

  const tombolTab = (t: Tab, label: string) => (
    <button
      onClick={() => setTab(t)}
      className={
        'px-4 py-2 text-sm border-b-2 -mb-px ' +
        (tab === t
          ? 'border-[#4aa3df] text-[#4aa3df] font-medium'
          : 'border-transparent text-gray-500 hover:text-gray-700')
      }
    >
      {label}
    </button>
  )

  const cipBucket = (b: BucketEntry) => (
    <button
      key={b.name}
      onClick={() => {
        setBucket(b.name)
        setPrefix('')
      }}
      className={
        'px-2.5 py-1 text-xs rounded-md border ' +
        (bucket === b.name
          ? 'bg-[#4aa3df] text-white border-[#4aa3df]'
          : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-100')
      }
    >
      {b.label}
    </button>
  )

  const cip = (s: Saring, label: string) => (
    <button
      onClick={() => setSaring(s)}
      className={
        'px-2.5 py-1 text-xs rounded-md border ' +
        (saring === s
          ? 'bg-[#4aa3df] text-white border-[#4aa3df]'
          : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-100')
      }
    >
      {label}
    </button>
  )

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="flex items-center justify-between px-6 py-4 bg-white border-b border-gray-200">
        <h1 className="text-lg font-semibold text-gray-900">Files</h1>
        <button onClick={() => navigate({ to: '/' })} className="px-3 py-1.5 text-sm text-gray-600 hover:text-gray-900 border border-gray-200 rounded-lg">Back to chat</button>
      </div>

      <div className="px-6 bg-white border-b border-gray-200 flex gap-1">
        {tombolTab('backup', 'Backups')}
        {tombolTab('objek', 'Object storage')}
      </div>

      <div className="p-6 max-w-3xl mx-auto">
        {error && (
          <div className="mb-4 px-4 py-2 bg-red-50 text-red-700 text-sm rounded-lg">{error}</div>
        )}

        {tab === 'backup' && (
          <>
            <div className="flex items-center justify-between mb-4 gap-3">
              <div className="flex items-center gap-1.5 flex-wrap">
                {cip('semua', 'All (' + backups.length + ')')}
                {cip('sql', 'Database (' + jumlah.sql + ')')}
                {cip('txt', 'Text archives (' + jumlah.txt + ')')}
              </div>
              <button
                onClick={() => load()}
                disabled={loading}
                className="px-3 py-1.5 text-sm text-gray-600 hover:text-gray-900 border border-gray-200 rounded-lg disabled:opacity-50 flex-shrink-0"
              >
                Reload
              </button>
            </div>

            {loading ? (
              <p className="text-gray-400 text-sm">Loading...</p>
            ) : terlihat.length === 0 ? (
              <p className="text-gray-400 text-sm">No files match this filter.</p>
            ) : (
              <div className="bg-white border border-gray-200 rounded-lg divide-y divide-gray-100">
                {terlihat.map((b) => (
                  <div key={b.filename} className="flex items-center justify-between px-4 py-3 gap-3">
                    <div className="min-w-0">
                      <p className="text-sm text-gray-900 truncate">{b.filename}</p>
                      <p className="text-xs text-gray-400">
                        {new Date(b.createdAt).toLocaleString('id-ID')} · {formatSize(b.sizeBytes)}
                      </p>
                    </div>
                    <button
                      onClick={() => handleDownload(b.filename)}
                      className="px-2.5 py-1 text-xs border border-gray-200 rounded-md text-gray-700 hover:bg-gray-100 flex-shrink-0"
                    >
                      Download
                    </button>
                  </div>
                ))}
              </div>
            )}

            <p className="mt-4 text-xs text-gray-400">
              Restore is only available on the DB Admin page, and only for .sql files.
            </p>
          </>
        )}

        {tab === 'objek' && (
          <>
            <div className="flex items-center justify-between mb-4 gap-3">
              <div className="flex items-center gap-1.5 flex-wrap">
                {buckets.map((b) => cipBucket(b))}
              </div>
              <button
                onClick={() => loadObjects(bucket, prefix, null)}
                disabled={loadingObjek || !bucket}
                className="px-3 py-1.5 text-sm text-gray-600 hover:text-gray-900 border border-gray-200 rounded-lg disabled:opacity-50 flex-shrink-0"
              >
                Reload
              </button>
            </div>

            <div className="mb-3 text-xs text-gray-500 flex items-center gap-1 flex-wrap">
              <button
                onClick={() => setPrefix('')}
                className="hover:text-gray-900 underline-offset-2 hover:underline"
              >
                {bucket || '—'}
              </button>
              {bagianPrefix.map((bagian, i) => (
                <span key={i} className="flex items-center gap-1">
                  <span className="text-gray-300">/</span>
                  <button
                    onClick={() => naikKe(i)}
                    className="hover:text-gray-900 underline-offset-2 hover:underline"
                  >
                    {bagian}
                  </button>
                </span>
              ))}
            </div>

            {loadingObjek && folders.length === 0 && objects.length === 0 ? (
              <p className="text-gray-400 text-sm">Loading...</p>
            ) : folders.length === 0 && objects.length === 0 ? (
              <p className="text-gray-400 text-sm">This folder is empty.</p>
            ) : (
              <div className="bg-white border border-gray-200 rounded-lg divide-y divide-gray-100">
                {folders.map((f) => (
                  <button
                    key={f}
                    onClick={() => setPrefix(f)}
                    className="w-full flex items-center gap-2 px-4 py-3 text-left hover:bg-gray-50"
                  >
                    <span className="text-base">📁</span>
                    <span className="text-sm text-gray-900 truncate">
                      {f.slice(prefix.length).replace(/\/$/, '')}
                    </span>
                  </button>
                ))}
                {objects.map((o) => (
                  <div key={o.key} className="flex items-center justify-between px-4 py-3 gap-3">
                    <div className="min-w-0">
                      <p className="text-sm text-gray-900 truncate">{o.key.slice(prefix.length)}</p>
                      <p className="text-xs text-gray-400">
                        {o.lastModified ? new Date(o.lastModified).toLocaleString('id-ID') : '—'} · {formatSize(o.size)}
                      </p>
                    </div>
                    <button
                      onClick={() => handleDownloadObject(o.key)}
                      className="px-2.5 py-1 text-xs border border-gray-200 rounded-md text-gray-700 hover:bg-gray-100 flex-shrink-0"
                    >
                      Download
                    </button>
                  </div>
                ))}
              </div>
            )}

            {cursor && (
              <button
                onClick={() => loadObjects(bucket, prefix, cursor)}
                disabled={loadingObjek}
                className="mt-4 w-full px-3 py-2 text-sm text-gray-600 hover:text-gray-900 border border-gray-200 rounded-lg disabled:opacity-50"
              >
                {loadingObjek ? 'Loading...' : 'Load more'}
              </button>
            )}

            <p className="mt-4 text-xs text-gray-400">
              Read-only. There is no delete, upload, or rename here — by design.
            </p>
          </>
        )}
      </div>
    </div>
  )
}
