import { useState, useEffect } from 'react'
import { Capacitor } from '@capacitor/core'
import { Filesystem, Directory } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import { attachmentsApi } from '../../services/api.service'
import type { Attachment } from '../../types'

// Bubble untuk lampiran BUKAN gambar: dokumen, lembar kerja, arsip.
//
// Berbeda dari AttachmentImage, berkasnya SENGAJA TIDAK diunduh saat bubble
// muncul -- hanya saat tombol ditekan. Gambar memang harus tampil, dokumen
// tidak. Percakapan berisi dua puluh lampiran Excel tidak boleh menarik dua
// puluh berkas dari server hanya untuk di-scroll lewat.

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function iconFor(fileName: string): string {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
  if (ext === 'pdf') return '📕'
  if (ext === 'txt') return '📄'
  if (ext === 'apk') return '📦'
  if (['xls', 'xlsx', 'csv'].includes(ext)) return '📊'
  if (['doc', 'docx'].includes(ext)) return '📝'
  if (['ppt', 'pptx'].includes(ext)) return '📽️'
  if (['zip', 'rar', '7z'].includes(ext)) return '🗜️'
  return '📎'
}

interface Props {
  attachment: Attachment
  mine: boolean
}

export default function AttachmentFile({ attachment, mine }: Props) {
  const [busy, setBusy] = useState(false)
  const [errDetail, setErrDetail] = useState('')
  const [downloaded, setDownloaded] = useState(false)
  const [localPath, setLocalPath] = useState<string | null>(null)
  // OPEN-FILE-WEB: salinan berkas di memori (blob:) agar tombol "Open file" juga
  // ada di web/iPhone. Safari iPhone menampilkan PDF/TXT/DOCX/XLSX dengan
  // pratinjau bawaannya. Selalu null di Electron dan Android.
  const [webUrl, setWebUrl] = useState<string | null>(null)
  useEffect(() => () => { if (webUrl) URL.revokeObjectURL(webUrl) }, [webUrl])

  const handleDownload = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setErrDetail('')
    try {
      const url = await attachmentsApi.getFile(attachment.id)
      const name = attachment.fileName || `file-${Date.now()}`

      if (Capacitor.isNativePlatform()) {
        // Jalur yang sama dengan Share Image di AttachmentImage: tulis ke
        // cache, ambil URI lewat FileProvider, serahkan ke Share sheet.
        const blob = await (await fetch(url)).blob()
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const r = new FileReader()
          r.onloadend = () => resolve(String(r.result))
          r.onerror = () => reject(new Error('Failed to read file'))
          r.readAsDataURL(blob)
        })
        await Filesystem.writeFile({ path: name, data: dataUrl, directory: Directory.Cache })
        const { uri } = await Filesystem.getUri({ directory: Directory.Cache, path: name })
        await Share.share({ title: name, url: uri })
      } else {
        // ELECTRON: Gunakan saveFileAs dialog untuk save + dapatkan path
        if (window.api?.saveFileAs) {
          const blob = await (await fetch(url)).blob()
          const arrayBuffer = await blob.arrayBuffer()
          const uint8Array = new Uint8Array(arrayBuffer)
          
          const result = await window.api.saveFileAs(name, uint8Array)
          
          if (result.ok) {
            if (!result.canceled && result.filePath) {
              setLocalPath(result.filePath)
              setDownloaded(true)
            } else if (result.canceled) {
              // User membatalkan dialog - tidak ada error
              setBusy(false)
              return
            }
          }
        } else {
          // Cabang WEB: pakai File System Access API atau <a download>
          //
          // Impor DINAMIS: File System Access API hanya ada di Chromium.
          // Menariknya ke bundle utama berarti membebani setiap pemakai
          // iPhone dengan kode yang tidak akan pernah dijalankan di sana.
          //
          // IZIN: requestPermission() butuh gestur pengguna yang masih
          // hangat, sementara ada dua await sebelum titik ini. Pada unduhan
          // PERTAMA setelah peramban dibuka ulang, izinnya bisa lewat
          // tenggat dan jatuh ke unduhan browser satu kali. Itu diterima:
          // pemakai tetap mendapat berkasnya.
          let tersimpan = false
          try {
            const { dukungFolderWeb, simpanKeFolderWeb } = await import(
              '../../services/folder-unduhan.service'
            )
            if (dukungFolderWeb()) {
              const blob = await (await fetch(url)).blob()
              tersimpan = await simpanKeFolderWeb(name, blob)
            }
          } catch (e) {
            console.warn('[AttachmentFile] folder pilihan gagal, pakai unduhan browser:', e)
          }

          if (!tersimpan) {
            const a = document.createElement('a')
            a.href = url
            a.download = name
            document.body.appendChild(a)
            a.click()
            a.remove()
          }
          // OPEN-FILE-WEB: diambil SESUDAH unduhan dipicu supaya perilaku unduh lama
          // tidak berubah sama sekali.
          const salinan = await (await fetch(url)).blob()
          // Tanpa charset, peramban menebak encoding lama untuk text/* -> UTF-8
          // tampil sebagai mojibake (terlihat 15 Des 2026 di cek_server_linux.txt).
          const tipe = salinan.type.startsWith('text/') && !/charset/i.test(salinan.type) ? salinan.type + ';charset=utf-8' : salinan.type
          setWebUrl(URL.createObjectURL(new Blob([salinan], { type: tipe })))
          setDownloaded(true)
        }
      }
    } catch (err) {
      // OPEN-FILE-WEB: Capacitor Share menolak dengan "Share canceled" saat lembar
      // Share ditutup. Itu pilihan pengguna, bukan unduhan gagal.
      if (/cancel/i.test(String((err as { message?: string })?.message ?? ''))) return
      // Detail aslinya ditampilkan, bukan pesan generik -- tanpa ini bug
      // lampiran di Android mustahil didiagnosa tanpa kabel USB.
      const status = (err as { response?: { status?: number } })?.response?.status
      const code = (err as { code?: string })?.code
      const msg = (err as { message?: string })?.message
      const detail = status != null ? `HTTP ${status}` : (code ?? msg ?? 'unknown error')
      console.error('[AttachmentFile] download gagal', attachment.id, detail, err)
      setErrDetail(detail)
    } finally {
      setBusy(false)
    }
  }

  // Handler untuk OPEN file (klik kedua) - hanya di Electron
  const handleOpen = async (): Promise<void> => {
    // OPEN-FILE-WEB: window.open dipanggil SEBELUM await apa pun agar masih
    // terhitung gestur pengguna (tidak diblokir sebagai popup di Safari).
    if (webUrl) { window.open(webUrl, '_blank', 'noopener'); return }
    if (!localPath || !window.electron?.openFile) return

    setBusy(true)
    setErrDetail('')
    try {
      const result = await window.electron.openFile(localPath)

      if (!result.ok) {
        setErrDetail(`Cannot open: ${result.error}`)
      }
    } catch (err) {
      const msg = (err as { message?: string })?.message
      setErrDetail(`Failed to open file: ${msg ?? 'unknown error'}`)
      console.error('[AttachmentFile] open gagal', localPath, err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mb-1">
      {/* Tombol Download — tampil selama belum tersimpan di Electron,
          atau selalu di Web/Mobile karena tidak ada localPath */}
      {!downloaded && (
        <button
          onClick={handleDownload}
          disabled={busy}
          title={busy ? 'Downloading...' : 'Download'}
          className={`w-full max-w-[17rem] flex items-center gap-2.5 px-2.5 py-2 rounded-lg border text-left transition-colors ${
            mine ? 'bg-white/60 border-green-200 hover:bg-white' : 'bg-gray-50 border-gray-200 hover:bg-gray-100'
          } ${busy ? 'opacity-60 cursor-wait' : ''}`}
        >
          <span className="text-2xl flex-shrink-0 leading-none">{iconFor(attachment.fileName)}</span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm text-gray-800 truncate">{attachment.fileName}</span>
            <span className="block text-[11px] text-gray-500">
              {busy ? 'Downloading...' : formatBytes(attachment.sizeBytes)}
            </span>
          </span>
          <span className="text-gray-400 flex-shrink-0 text-sm">⬇</span>
        </button>
      )}

      {/* Tombol Open — muncul setelah download sukses di Electron */}
      {downloaded && (localPath || webUrl) && (
        <div className="flex flex-col gap-1">
          {/* Baris atas: nama file */}
          <div
            className={`w-full max-w-[17rem] flex items-center gap-2.5 px-2.5 py-1.5 rounded-t-lg border-x border-t ${
              mine ? 'bg-white/60 border-green-200' : 'bg-gray-50 border-gray-200'
            }`}
          >
            <span className="text-2xl flex-shrink-0 leading-none">{iconFor(attachment.fileName)}</span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm text-gray-800 truncate">{attachment.fileName}</span>
              <span className="block text-[11px] text-green-600">✓ Saved</span>
            </span>
          </div>

          {/* Baris bawah: dua tombol */}
          <div className="w-full max-w-[17rem] flex rounded-b-lg border overflow-hidden border-gray-200">
            {/* Unduh ulang */}
            <button
              onClick={() => { setDownloaded(false); setLocalPath(null); setWebUrl(null) }}
              disabled={busy}
              title="Download again to another location"
              className={`flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 text-[11px] text-gray-500 hover:bg-gray-100 transition-colors border-r border-gray-200 ${
                busy ? 'opacity-60 cursor-wait' : ''
              }`}
            >
              <span>⬇</span>
              <span>Download again</span>
            </button>

            {/* Buka file */}
            <button
              onClick={handleOpen}
              disabled={busy}
              title="Open with the default application"
              className={`flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 text-[11px] font-medium transition-colors ${
                mine
                  ? 'text-green-700 hover:bg-green-50'
                  : 'text-blue-700 hover:bg-blue-50'
              } ${busy ? 'opacity-60 cursor-wait' : ''}`}
            >
              <span>📂</span>
              <span>{busy ? 'Opening...' : 'Open file'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Error message */}
      {errDetail !== '' && (
        <div className="mt-1 text-[11px] text-red-600">
          {downloaded ? 'Error: ' : 'Download failed: '}
          {errDetail}
        </div>
      )}
    </div>
  )
}
