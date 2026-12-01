import { useEffect, useState } from 'react'
import { Capacitor } from '@capacitor/core'
import { isEnabled } from '../../services/notification.service'
import { IS_WEB, NOTIF_ENABLED_KEY, NOTIF_SOUND_KEY, SERVER_URL } from '../../config/constants'
import { aktifkanPushWeb, izinNotifikasi } from '../../services/push-web.service'
import {
  dukungFolderWeb,
  lupakanFolderWeb,
  namaFolderWeb,
  pilihFolderWeb
} from '../../services/folder-unduhan.service'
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
  const [folderWeb, setFolderWeb] = useState<string | null>(null)
  const [folderSibuk, setFolderSibuk] = useState(false)
  const [folderGalat, setFolderGalat] = useState<string | null>(null)

  // Handle folder tersimpan di IndexedDB (bukan localStorage -- ia bukan
  // JSON), jadi namanya hanya bisa dibaca secara asinkron.
  useEffect(() => {
    let batal = false
    void namaFolderWeb().then((n) => {
      if (!batal) setFolderWeb(n)
    })
    return () => {
      batal = true
    }
  }, [])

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
      setError(e instanceof Error ? e.message : 'Failed to save settings.')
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
  // showDirectoryPicker WAJIB dari gestur pengguna, sama seperti
  // Notification.requestPermission di atas.
  const handlePilihFolderWeb = async () => {
    setFolderGalat(null)
    setFolderSibuk(true)
    try {
      const hasil = await pilihFolderWeb()
      if (hasil.ok) setFolderWeb(hasil.nama)
      // alasan kosong = pengguna menutup dialog sendiri. Bukan galat,
      // jadi tidak ada tulisan merah.
      else if (hasil.alasan) setFolderGalat(hasil.alasan)
    } finally {
      setFolderSibuk(false)
    }
  }

  const handleLupakanFolderWeb = async () => {
    await lupakanFolderWeb()
    setFolderWeb(null)
    setFolderGalat(null)
  }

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
      setPwError('Password must be at least 8 characters.')
      return
    }
    if (newPass !== confirmPass) {
      setPwError('Passwords do not match.')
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
                    {/* Server dan Download Folder adalah konsep Electron.
                        Dulu dijaga !isNative, dan Capacitor.isNativePlatform()
                        bernilai FALSE di browser -- akibatnya alamat server
                        terpampang kepada setiap karyawan dan pasien yang
                        membuka versi web, dan tombol Browse di bawahnya
                        memanggil window.api!.pickDownloadFolder() yang tidak
                        ada di sana sehingga melempar TypeError.
                        adaJembatanDesktop memeriksa KEMAMPUAN; pola yang sama
                        sudah dipakai tab Startup di bawah. */}
                    {adaJembatanDesktop ? (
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
                    ) : IS_WEB ? (
                      <div className="flex flex-col gap-2 max-w-md">
                        <label className="text-gray-300 text-sm">Download Folder</label>
                        {dukungFolderWeb() ? (
                          <>
                            <div className="flex gap-2">
                              <input
                                readOnly
                                value={folderWeb ?? '(browser download folder)'}
                                className="flex-1 bg-gray-700 text-white text-sm rounded px-3 py-1.5 outline-none"
                              />
                              <button
                                type="button"
                                onClick={handlePilihFolderWeb}
                                disabled={folderSibuk}
                                className="px-3 py-1.5 bg-gray-600 hover:bg-gray-500 disabled:opacity-50 text-white text-sm rounded"
                              >
                                {folderSibuk ? 'Opening...' : 'Browse'}
                              </button>
                            </div>
                            {folderWeb && (
                              <button
                                type="button"
                                onClick={handleLupakanFolderWeb}
                                className="self-start text-blue-400 hover:text-blue-300 text-xs underline"
                              >
                                Use the browser download folder
                              </button>
                            )}
                            <p className="text-gray-400 text-xs leading-relaxed">
                              Downloaded files are written straight into this folder. Chrome
                              may ask you to confirm permission once more after the browser
                              is closed and reopened &mdash; that is normal behaviour, not a
                              fault.
                            </p>
                          </>
                        ) : (
                          <p className="text-gray-400 text-xs leading-relaxed">
                            This browser does not let a web app choose a destination
                            folder, so downloads go to the browser download folder. Only
                            Chrome and Edge on a computer support it &mdash; Safari,
                            including on iPhone, and Firefox do not. In Chrome, the setting
                            &quot;Ask where to save each file before downloading&quot;
                            lets you choose a folder for every download.
                          </p>
                        )}
                        {folderGalat && <p className="text-red-400 text-xs">{folderGalat}</p>}
                      </div>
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
                      Only available in the desktop app.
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
                          Notifications when the app is closed
                        </p>
                        <p className="text-gray-400 text-xs leading-relaxed">
                          The two switches above only work while this tab is open.
                          The browser permission below keeps messages arriving after
                          the tab is closed. On iPhone, the app must be added to the
                          Home Screen first via Share &rarr; Add to Home Screen.
                        </p>
                        {izinPush === 'granted' ? (
                          <div className="flex items-center gap-3">
                            <p className="text-green-400 text-sm">Permission granted.</p>
                            <button
                              type="button"
                              onClick={handleAktifkanPush}
                              disabled={pushSedangDiproses}
                              className="text-blue-400 hover:text-blue-300 disabled:opacity-50 text-xs underline"
                            >
                              {pushSedangDiproses ? 'Re-registering...' : 'Re-register'}
                            </button>
                          </div>
                        ) : izinPush === 'denied' ? (
                          <p className="text-yellow-400 text-xs leading-relaxed">
                            Permission is blocked in this browser. Open the site settings,
                            allow Notifications, then reload the page.
                          </p>
                        ) : izinPush === 'perlu-dipasang' ? (
                          <div className="text-yellow-400 text-xs leading-relaxed space-y-1">
                            <p className="font-medium">
                              Add to your Home Screen first to enable notifications.
                            </p>
                            <p>1. Tap the Share icon in the Safari toolbar</p>
                            <p>2. Scroll down and choose Add to Home Screen</p>
                            <p>3. Tap Add</p>
                            <p>
                              4. Open NNI Messenger from the Home Screen, sign in, then come
                              back to this screen
                            </p>
                          </div>
                        ) : izinPush === 'tidak-didukung' ? (
                          <p className="text-gray-400 text-sm">
                            This browser does not support background notifications.
                          </p>
                        ) : (
                          <button
                            type="button"
                            onClick={handleAktifkanPush}
                            disabled={pushSedangDiproses}
                            className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm rounded px-3 py-1.5"
                          >
                            {pushSedangDiproses ? 'Enabling...' : 'Enable notifications'}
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
                      Change your login password. Minimum 8 characters.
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
