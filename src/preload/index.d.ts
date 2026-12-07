import { ElectronAPI as BaseElectronAPI } from '@electron-toolkit/preload'

interface MenuBridge {
  onNewUser: (callback: () => void) => () => void
  onLogout: (callback: () => void) => () => void
  onSettings: (callback: () => void) => () => void
  onMyProfile: (callback: () => void) => () => void
  onAbout: (callback: () => void) => () => void
  saveFileAs: (
    fileName: string,
    data: Uint8Array
  ) => Promise<{ ok: true; canceled?: boolean; filePath?: string } | { ok: false; error: string }>
  copyImage: (data: Uint8Array) => Promise<{ ok: true } | { ok: false; error: string }>
  getSettings: () => Promise<{ downloadDir: string | null; openAtLogin: boolean }>
  setSettings: (patch: { downloadDir?: string; openAtLogin?: boolean }) => Promise<{ ok: true; downloadDir: string | null; openAtLogin: boolean } | { ok: false; error: string }>
  pickDownloadFolder: () => Promise<{ canceled: true } | { canceled: false; path: string }>
  focusWindow: () => Promise<void>
  nudgeWindow: () => Promise<void>
  showNotification: (opts: { title: string; body: string; silent?: boolean }) => Promise<string>
}

// Extend base ElectronAPI dengan fitur tambahan
interface ElectronAPI extends BaseElectronAPI {
  openFile: (filePath: string) => Promise<{ ok: boolean; error?: string }>
  hasDefaultApp: (extension: string) => Promise<{ ok: boolean; hasApp?: boolean; error?: string }>
}

declare global {
  interface Window {
    electron: ElectronAPI
    api: MenuBridge
  }
}
