// FileExplorerPage — menelusuri berkas yang dihasilkan server.
//
// Dua tab:
//   Backups        daftar isi /app/backend/backups: dump .sql dan
//                  arsip teks percakapan .txt
//   Object storage MinIO. Belum ada backendnya; rute /api/files pernah
//                  dirancang lalu hilang bersama cabang yang tidak
//                  pernah masuk Git. Tab ini menyatakan itu apa adanya
//                  alih-alih memanggil rute yang akan menjawab 404.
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
import { dbAdminApi } from '../../services/api.service'
import { useAuthStore } from '../../stores/auth.store'

type Tab = 'backup' | 'objek'
type Saring = 'semua' | 'sql' | 'txt'

interface BackupEntry {
  filename: string
  sizeBytes: number
  createdAt: string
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
                {cip('semua', 'Semua (' + backups.length + ')')}
                {cip('sql', 'Database (' + jumlah.sql + ')')}
                {cip('txt', 'Arsip teks (' + jumlah.txt + ')')}
              </div>
              <button
                onClick={() => load()}
                disabled={loading}
                className="px-3 py-1.5 text-sm text-gray-600 hover:text-gray-900 border border-gray-200 rounded-lg disabled:opacity-50 flex-shrink-0"
              >
                Muat ulang
              </button>
            </div>

            {loading ? (
              <p className="text-gray-400 text-sm">Memuat...</p>
            ) : terlihat.length === 0 ? (
              <p className="text-gray-400 text-sm">Tidak ada berkas pada saringan ini.</p>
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
                      Unduh
                    </button>
                  </div>
                ))}
              </div>
            )}

            <p className="mt-4 text-xs text-gray-400">
              Restore hanya tersedia di halaman DB Admin, dan hanya untuk berkas .sql.
            </p>
          </>
        )}

        {tab === 'objek' && (
          <div className="bg-white border border-gray-200 rounded-lg p-6">
            <p className="text-sm text-gray-900 font-medium mb-2">Belum tersedia</p>
            <p className="text-sm text-gray-600">
              Penelusuran MinIO membutuhkan rute <span className="font-mono text-xs bg-gray-100 px-1 rounded">/api/files</span>{' '}
              di server, dan rute itu belum ada. Tab ini sengaja tidak memanggil apa pun
              supaya tidak menampilkan galat yang menyesatkan.
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
