// OTA-WEB — daftar keadaan yang membuat muat ulang otomatis TIDAK aman.
//
// Komponen melapor lewat tandai(kunci, aktif); pembungkus aksi kirim memakai
// mulai/selesai karena bisa berjalan bersamaan. Modul ini sengaja tanpa
// import apa pun supaya aman diimpor dari mana saja, termasuk di EXE/APK
// (di sana ia hanya mencatat; tidak ada yang membacanya).
const bendera = new Set<string>()
const hitungan = new Map<string, number>()

export function tandai(kunci: string, aktif: boolean): void {
  if (aktif) bendera.add(kunci)
  else bendera.delete(kunci)
}

export function mulai(kunci: string): void {
  hitungan.set(kunci, (hitungan.get(kunci) ?? 0) + 1)
}

export function selesai(kunci: string): void {
  const n = (hitungan.get(kunci) ?? 1) - 1
  if (n <= 0) hitungan.delete(kunci)
  else hitungan.set(kunci, n)
}

export function daftarSibuk(): string[] {
  return [...bendera, ...[...hitungan.keys()].map((k) => `${k}x${hitungan.get(k)}`)]
}
