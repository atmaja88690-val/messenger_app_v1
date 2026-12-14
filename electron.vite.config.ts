import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import { execSync } from 'child_process' // OTA-WEB
import { mkdirSync, writeFileSync } from 'fs' // OTA-WEB
import react from '@vitejs/plugin-react'
import { readFileSync } from 'fs'

// Versi diambil dari package.json SAAT BUILD. Sebelumnya APP_VERSION ditulis
// tangan di constants.ts, dan sekali terlupa akibatnya tidak kelihatan sampai
// terlambat: v1.3.4 sudah terpasang di laptop karyawan sementara dialog About
// menyebut 1.3.3, sehingga tidak ada cara memastikan versi mana yang beredar.
const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string }

// OTA-WEB: identitas build. Ditanam ke bundle sebagai __BUILD_ID__ dan
// ditulis ke out/renderer/version.json. Hanya versi WEB yang membacanya
// (services/ota-web.ts); EXE/APK ikut membawa berkasnya tanpa memakainya.
function hitungBuildId(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  const waktu = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  let git = 'nogit'
  let kotor = ''
  try {
    git = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
    kotor = execSync('git status --porcelain --untracked-files=no', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() ? '-dirty' : ''
  } catch {
    // tanpa git: tetap unik karena memuat detik
  }
  return `${waktu}-${git}${kotor}`
}
const BUILD_ID = hitungBuildId()
const nnimVersionJson = () => ({
  name: 'nnim-version-json',
  apply: 'build' as const,
  closeBundle(): void {
    const dir = resolve('out/renderer')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      resolve(dir, 'version.json'),
      JSON.stringify({ id: BUILD_ID, versi: pkg.version, dibuat: new Date().toISOString() }) + '\n'
    )
  }
})

export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    resolve: {
      alias: { '@renderer': resolve('src/renderer/src') }
    },
    define: { __APP_VERSION__: JSON.stringify(pkg.version), __BUILD_ID__: JSON.stringify(BUILD_ID) }, // OTA-WEB
    plugins: [react(), nnimVersionJson()], // OTA-WEB
    server: {
      proxy: {
        '/api': {
          target: 'https://chat.bsilongevity.com:4443',
          changeOrigin: true,
          secure: false,
          configure: (proxy) => {
            proxy.on('proxyReq', (_req, req) => {
              console.log('[proxy →]', req.method, req.url)
            })
            proxy.on('proxyRes', (proxyRes, req) => {
              console.log('[proxy ←]', proxyRes.statusCode, req.url)
            })
            proxy.on('error', (err, req) => {
              console.log('[proxy ✗]', req.url, err.message)
            })
          }
        },
        '/ws': {
          target: 'wss://chat.bsilongevity.com:4443',
          ws: true,
          changeOrigin: true,
          secure: false
        }
      }
    }
  }
})
