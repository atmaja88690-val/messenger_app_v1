import { useEffect, useState } from 'react'
import { Capacitor } from '@capacitor/core'
import { isEnabled } from '../../services/notification.service'
import { IS_WEB, NOTIF_ENABLED_KEY, NOTIF_SOUND_KEY, SERVER_URL } from '../../config/constants'
import { aktifkanPushWeb, izinNotifikasi } from '../../services/push-web.service'
import { authApi } from '../../services/api.service'

interface Settings {
  downloadDir: string | null
  openAtLogin: boolean
}

interface SettingsDialogProps {
  onClose: () => void
}

type Tab = 'general' | 'startup' | 'notifications' | 'account'

const TABS: { id: Tab; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'startup', label: 'Startup' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'account', label: 'Account' }
]

export default function SettingsDialog({ onClose }: SettingsDialogProps) {
  const [settings, setSettings] = useState<Settings>({ downloadDir: null, openAtLogin: false })
  const isNative = Capacitor.isNativePlatform()
  // Pemeriksaan KEMAMPUAN, bukan tebakan platform.
  // Capacitor.isNativePlatform() bernilai FALSE di Electron -- memakainya di
  // sini justru akan menyembunyikan tab Startup di satu-satunya platform yang
  // mendukungnya. Yang menentukan hanyalah: apakah jembatan IPC Electron ada.
  const adaJembatanDesktop =
    typeof window !== 'undefined' && typeof window.api?.setSettings === 'function'
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notifEnabled, setNotifEnabled] = useState(() => isEnabled(NOTIF_ENABLED_KEY))
  const [notifSound, setNotifSound] = useState(() => isEnabled(NOTIF_SOUND_KEY))
  const [activeTab, setActiveTab] = useState<Tab>('general')
  const [newPass, setNewPass] = useState('')
  const [confirmPass, setConfirmPass] = useState('')
  const [pwSaving, setPwSaving] = useState(false)
  const [pwError, setPwError] = useState<string | null>(null)
  const [pwSuccess, setPwSuccess] = useState(false)
  // Izin notifikasi browser adalah LAPISAN BERBEDA dari dua sakelar di
  // tab ini. Sakelar mengatur notifikasi yang lahir dari peristiwa
  // WebSocket -- hidup hanya selama halaman terbuka. Izin browser
  // mengatur push yang datang saat halaman TERTUTUP. Satu tidak
  // menggantikan yang lain, dan menyatukannya jadi satu sakelar akan
  // membuat pengguna mengira sudah aman padahal belum.
  const [izinPush, setIzinPush] = useState<ReturnType<typeof izinNotifikasi>>(() =>
    izinNotifikasi()
  )
  const [pushSedangDiproses, setPushSedangDiproses] = useState(false)
  const [pushGalat, setPushGalat] = useState<string | null>(null)

  useEffect(() => {
    if (!window.api?.getSettings) {
      // Android/Capacitor: tak ada IPC Electron. Pakai default, jangan crash.
      setLoading(false)
      return
    }
    window.api.getSettings().then((s) => {
      setSettings(s)
      setLoading(false)
    })
  }, [])

  const handlePickFolder = async () => {
    const result = await window.api!.pickDownloadFolder()
    if (result.canceled === false) {
      setSettings((prev) => ({ ...prev, downloadDir: result.path }))
    }
  }

  const handleSave = async () => {
    setSaving(true)
    setError(null)

    // Setelan notifikasi hidup di localStorage dan BEKERJA di semua platform.
    // Disimpan lebih dulu, sebelum apa pun yang bisa gagal, supaya ia tidak
    // ikut tersandera oleh jembatan desktop yang tidak ada.
    localStorage.setItem(NOTIF_ENABLED_KEY, String(notifEnabled))
    localStorage.setItem(NOTIF_SOUND_KEY, String(notifSound))

    // Dulu baris di bawah memakai window.api!.setSettings tanpa penjaga.
    // Di Android window.api undefined, TypeError dilempar, dan karena tidak
    // ada finally, setSaving(false) tidak pernah jalan -- tombolnya membeku
    // di "Saving..." selamanya tanpa galat yang terlihat pengguna.
    try {
      if (!adaJembatanDesktop) {
        onClose()
        return
      }
      const result = await window.api!.setSettings({
        ...settings,
        downloadDir: settings.downloadDir ?? undefined
      })
      if (result.ok) {
        onClose()
      } else {
        setError(result.error)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal menyimpan setelan.')
    } finally {
      setSaving(false)
    }
  }

  // Notification.requestPermission() hanya sah di dalam gestur pengguna.
  // Rantai ini menjaganya: onClick -> handleAktifkanPush (sinkron sampai
  // await pertama) -> aktifkanPushWeb (sinkron sampai await pertama, yang
  // justru requestPermission itu sendiri). Jadi pemanggilannya masih
  // berada di giliran sinkron yang sama dengan klik. Memindahkannya ke
  // useEffect, atau menaruh await apa pun sebelumnya, akan membuat Safari
  // menolaknya tanpa pesan.
  const handleAktifkanPush = async () => {
    setPushGalat(null)
    setPushSedangDiproses(true)
    try {
      const hasil = await aktifkanPushWeb()
      if (!hasil.ok) setPushGalat(hasil.alasan)
    } finally {
      setIzinPush(izinNotifikasi())
      setPushSedangDiproses(false)
    }
  }

  const handleChangePassword = async () => {
    setPwError(null)
    setPwSuccess(false)
    if (newPass.length < 8) {
      setPwError('Password minimal 8 karakter.')
      return
    }
    if (newPass !== confirmPass) {
      setPwError('Konfirmasi password tidak cocok.')
      return
    }
    setPwSaving(true)
    try {
      await authApi.changePassword(newPass)
      setPwSuccess(true)
      setNewPass('')
      setConfirmPass('')
    } catch {
      setPwError('Failed to change password. Please try again.')
    } finally {
      setPwSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50">
      <div className="bg-gray-800 rounded-lg w-[640px] h-[420px] flex flex-col shadow-xl overflow-hidden">
        <div className="px-6 pt-5 pb-3 border-b border-gray-700">
          <h2 className="text-white font-semibold text-lg">Settings</h2>
        </div>

        {loading ? (
          <div className="flex-1 flex items-center justify-center">
            <p className="text-gray-400 text-sm">Loading...</p>
          </div>
        ) : (
          <>
            <div className="flex-1 flex min-h-0">
              {/* Sidebar navigasi kategori */}
              <nav className="w-40 flex-shrink-0 border-r border-gray-700 py-3 flex flex-col gap-1">
                {TABS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setActiveTab(t.id)}
                    className={`text-left px-4 py-2 text-sm transition-colors ${
                      activeTab === t.id
                        ? 'bg-gray-700 text-white border-l-2 border-blue-500'
                        : 'text-gray-400 hover:text-white hover:bg-gray-700'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </nav>

              {/* Panel konten sesuai tab aktif */}
              <div className="flex-1 overflow-y-auto p-6 flex flex-col gap-4">
                {activeTab === 'general' && (
                  <>
                    {!isNative ? (
                      <>
                    <div className="flex flex-col gap-1">
                      <label className="text-gray-300 text-sm">Server</label>
                      <input
                        readOnly
                        value={SERVER_URL}
                        className="bg-gray-900 text-gray-400 text-sm rounded px-3 py-1.5 outline-none cursor-not-allowed"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <label className="text-gray-300 text-sm">Download Folder</label>
                      <div className="flex gap-2">
                        <input
                          readOnly
                          value={settings.downloadDir ?? '(default)'}
                          className="flex-1 bg-gray-700 text-white text-sm rounded px-3 py-1.5 outline-none"
                        />
                        <button
                          onClick={handlePickFolder}
                          className="px-3 py-1.5 bg-gray-600 hover:bg-gray-500 text-white text-sm rounded"
                        >
                          Browse
                        </button>
                      </div>
                    </div>
                      </>
                    ) : (
                      <p className="text-gray-400 text-sm">Managed by administrator.</p>
                    )}
                  </>
                )}

                {activeTab === 'startup' &&
                  (adaJembatanDesktop ? (
                    <div className="flex items-center gap-3">
                      <input
                        type="checkbox"
                        id="openAtLogin"
                        checked={settings.openAtLogin}
                        onChange={(e) =>
                          setSettings((prev) => ({ ...prev, openAtLogin: e.target.checked }))
                        }
                        className="w-4 h-4 accent-blue-500"
                      />
                      <label htmlFor="openAtLogin" className="text-gray-300 text-sm">
                        Open at login
                      </label>
                    </div>
                  ) : (
                    // "Open at login" diatur sistem operasi lewat IPC Electron.
                    // Di Android jembatan itu tidak ada, dan kotak centang yang
                    // tidak pernah berpengaruh lebih menyesatkan daripada
                    // kalimat jujur. Pola yang sama dipakai tab General.
                    <p className="text-gray-400 text-sm">
                      Hanya tersedia di aplikasi desktop.
                    </p>
                  ))}

                {activeTab === 'notifications' && (
                  <div className="space-y-3">
                    <div className="flex items-center gap-3">
                      <input
                        type="checkbox"
                        id="notifEnabled"
                        checked={notifEnabled}
                        onChange={(e) => setNotifEnabled(e.target.checked)}
                        className="w-4 h-4 accent-blue-500"
                      />
                      <label htmlFor="notifEnabled" className="text-gray-300 text-sm">
                        Show notifications for new messages
                      </label>
                    </div>
                    <div className="flex items-center gap-3">
                      <input
                        type="checkbox"
                        id="notifSound"
                        checked={notifSound}
                        disabled={!notifEnabled}
                        onChange={(e) => setNotifSound(e.target.checked)}
                        className="w-4 h-4 accent-blue-500 disabled:opacity-40"
                      />
                      <label htmlFor="notifSound" className="text-gray-300 text-sm">
                        Play sound
                      </label>
                    </div>

                    {IS_WEB && (
                      <div className="border-t border-gray-700 pt-3 mt-1 space-y-2">
                        <p className="text-gray-300 text-sm font-medium">
                          Notifikasi saat aplikasi tertutup
                        </p>
                        <p className="text-gray-400 text-xs leading-relaxed">
                          Dua sakelar di atas hanya bekerja selama tab ini terbuka.
                          Izin browser di bawah membuat pesan tetap sampai setelah
                          tab ditutup. Di iPhone, aplikasi harus dipasang ke layar
                          Home lebih dulu lewat Bagikan &rarr; Tambahkan ke Layar Utama.
                        </p>
                        {izinPush === 'granted' ? (
                          <div className="flex items-center gap-3">
                            <p className="text-green-400 text-sm">Izin sudah diberikan.</p>
                            <button
                              type="button"
                              onClick={handleAktifkanPush}
                              disabled={pushSedangDiproses}
                              className="text-blue-400 hover:text-blue-300 disabled:opacity-50 text-xs underline"
                            >
                              {pushSedangDiproses ? 'Mendaftar ulang...' : 'Daftarkan ulang'}
                            </button>
                          </div>
                        ) : izinPush === 'denied' ? (
                          <p className="text-yellow-400 text-xs leading-relaxed">
                            Izin diblokir di browser ini. Buka setelan situs di browser,
                            izinkan Notifications, lalu muat ulang halaman.
                          </p>
                        ) : izinPush === 'perlu-dipasang' ? (
                          <div className="text-yellow-400 text-xs leading-relaxed space-y-1">
                            <p className="font-medium">
                              Pasang ke layar Home dulu agar notifikasi bisa aktif.
                            </p>
                            <p>1. Ketuk ikon Bagikan di bilah bawah Safari</p>
                            <p>2. Gulir ke bawah, pilih Tambahkan ke Layar Utama</p>
                            <p>3. Ketuk Tambah</p>
                            <p>
                              4. Buka NNI Messenger dari layar Home, login, lalu kembali
                              ke layar ini
                            </p>
                          </div>
                        ) : izinPush === 'tidak-didukung' ? (
                          <p className="text-gray-400 text-sm">
                            Browser ini tidak mendukung notifikasi latar belakang.
                          </p>
                        ) : (
                          <button
                            type="button"
                            onClick={handleAktifkanPush}
                            disabled={pushSedangDiproses}
                            className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm rounded px-3 py-1.5"
                          >
                            {pushSedangDiproses ? 'Mengaktifkan...' : 'Aktifkan notifikasi'}
                          </button>
                        )}
                        {pushGalat && <p className="text-red-400 text-xs">{pushGalat}</p>}
                      </div>
                    )}
                  </div>
                )}

                {activeTab === 'account' && (
                  <div className="flex flex-col gap-3 max-w-sm">
                    <p className="text-gray-400 text-xs">
                      Ubah password login Anda. Minimal 8 karakter.
                    </p>
                    <div className="flex flex-col gap-1">
                      <label className="text-gray-300 text-sm">New Password</label>
                      <input
                        type="password"
                        value={newPass}
                        maxLength={128}
                        onChange={(e) => setNewPass(e.target.value)}
                        className="bg-gray-700 text-white text-sm rounded px-3 py-1.5 outline-none focus:ring-1 focus:ring-blue-500"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <label className="text-gray-300 text-sm">Confirm Password</label>
                      <input
                        type="password"
                        value={confirmPass}
                        maxLength={128}
                        onChange={(e) => setConfirmPass(e.target.value)}
                        className="bg-gray-700 text-white text-sm rounded px-3 py-1.5 outline-none focus:ring-1 focus:ring-blue-500"
                      />
                    </div>
                    {pwError && <p className="text-red-400 text-sm">{pwError}</p>}
                    {pwSuccess && <p className="text-green-400 text-sm">Password changed successfully.</p>}
                    <button
                      onClick={handleChangePassword}
                      disabled={pwSaving}
                      className="self-start px-4 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm rounded"
                    >
                      {pwSaving ? 'Changing...' : 'Change Password'}
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Footer global */}
            <div className="px-6 py-3 border-t border-gray-700 flex items-center justify-end gap-2">
              {error && <p className="text-red-400 text-sm mr-auto">{error}</p>}
              <button
                onClick={onClose}
                className="px-4 py-1.5 bg-gray-700 hover:bg-gray-600 text-white text-sm rounded"
              >
                Cancel
              </button>
              <button
                onClick={handleSave}
                disabled={saving}
                className="px-4 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm rounded"
              >
                {saving ? 'Saving...' : 'Save'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
