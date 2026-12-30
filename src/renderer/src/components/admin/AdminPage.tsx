import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { adminApi } from '../../services/api.service'
import { useAuthStore } from '../../stores/auth.store'
import type { User } from '../../types'
import Avatar from '../chat/Avatar'

interface AdminUser extends User {
  _count?: { sessions: number; messages: number }
}
interface Stats {
  totalUsers?: number
  activeUsers?: number
  totalMessages?: number
  totalConversations?: number
  activeSessions?: number
}

const PAGE_SIZE = 20
const actBtn = 'px-2.5 py-1 text-xs border border-gray-200 rounded-md text-gray-700 hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed'
const actBtnDanger = 'px-2.5 py-1 text-xs border border-red-200 rounded-md text-red-600 hover:bg-red-50 disabled:opacity-40 disabled:cursor-not-allowed'
const STATUS_DOT: Record<string, string> = {
  AVAILABLE: 'bg-green-500',
  AWAY: 'bg-yellow-500',
  DND: 'bg-red-500',
  OFFLINE: 'bg-gray-400'
}

function errMsg(e: any, fallback: string): string {
  const d = e?.response?.data?.error
  if (typeof d === 'string') return d
  if (d?.formErrors?.length) return d.formErrors[0]
  if (d?.fieldErrors) {
    const first = Object.entries(d.fieldErrors)[0]
    if (first) return `${first[0]}: ${(first[1] as string[])[0]}`
  }
  return fallback
}

function CtxItem({ label, icon, danger, disabled, onClick }: {
  label: string; icon: string; danger?: boolean; disabled?: boolean; onClick: () => void
}) {
  return (
    <button
      disabled={disabled}
      onClick={onClick}
      className={`w-full flex items-center gap-2.5 px-3 py-2 text-left text-sm disabled:opacity-40 disabled:cursor-not-allowed ${danger ? 'text-red-600 hover:bg-red-50' : 'text-gray-700 hover:bg-gray-100'} disabled:hover:bg-transparent`}
    >
      <span className="w-4 text-center">{icon}</span>{label}
    </button>
  )
}

function UserContextMenu({ u, x, y, isSelf, onClose, onEdit, onToggleActive, onRole, onPassword, onDelete }: {
  u: AdminUser; x: number; y: number; isSelf: boolean; onClose: () => void
  onEdit: () => void; onToggleActive: () => void; onRole: (peran: 'USER' | 'ADMIN' | 'PASIEN') => void
  onPassword: () => void; onDelete: () => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number; ready: boolean }>({ left: x, top: y, ready: false })
  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const margin = 8
    let left = x
    let top = y
    if (left + rect.width + margin > window.innerWidth) left = window.innerWidth - rect.width - margin
    if (top + rect.height + margin > window.innerHeight) top = window.innerHeight - rect.height - margin
    setPos({ left: Math.max(margin, left), top: Math.max(margin, top), ready: true })
  }, [x, y])

  const isMod = u.accountType === 'MODERATOR'
  const deleted = u.username.startsWith('deleted_')
  const locked = isSelf || deleted || isMod
  const wrap = (fn: () => void) => () => { fn(); onClose() }

  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} onContextMenu={(e) => { e.preventDefault(); onClose() }} />
      <div
        ref={menuRef}
        className="fixed z-50 w-60 bg-white rounded-xl shadow-xl border border-gray-200 py-1"
        style={{ left: pos.left, top: pos.top, visibility: pos.ready ? 'visible' : 'hidden' }}
      >
        <div className="px-3 py-2 border-b border-gray-100">
          <div className="text-sm font-semibold text-gray-900 truncate">{u.displayName}</div>
          <div className="text-xs text-gray-500 truncate">@{u.username}</div>
          {isMod && <div className="mt-1 text-xs text-amber-700">Moderator account - permanently locked</div>}
        </div>
        {/* Tiga butir peran menggantikan sakelar dua arah yang dicabut.
            Memanggil ubahPeran -- fungsi yang sama dengan dropdown di baris
            tabel, lewat /account-type yang memeriksa peran di server. Jalur
            lama /set-admin tidak memeriksa PASIEN, dan itu sebabnya dibuang.
            Menu ini satu-satunya jalur ubah peran di layar sempit. */}
        <CtxItem icon="S" label="Set as Staff" disabled={locked || u.accountType === 'USER'} onClick={wrap(() => onRole('USER'))} />
        <CtxItem icon="A" label="Set as Admin" disabled={locked || u.accountType === 'ADMIN'} onClick={wrap(() => onRole('ADMIN'))} />
        <CtxItem icon="P" label="Set as Patient" disabled={locked || (u.accountType as string) === 'PASIEN'} onClick={wrap(() => onRole('PASIEN'))} />
        <div className="my-1 border-t border-gray-100" />
        <CtxItem icon="E" label="Edit profile" disabled={locked} onClick={wrap(onEdit)} />
        <CtxItem icon="K" label="Reset password" disabled={deleted || isMod} onClick={wrap(onPassword)} />
        <CtxItem icon="O" label={u.isActive ? 'Deactivate' : 'Activate'} disabled={locked} onClick={wrap(onToggleActive)} />
        <div className="my-1 border-t border-gray-100" />
        <CtxItem icon="X" label="Delete user" danger disabled={locked} onClick={wrap(onDelete)} />
      </div>
    </>
  )
}

export default function AdminPage() {
  const navigate = useNavigate()
  const me = useAuthStore((s) => s.user)
  const logout = useAuthStore((s) => s.logout)
  const [users, setUsers] = useState<AdminUser[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [stats, setStats] = useState<Stats>({})
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const [showCreate, setShowCreate] = useState(false)
  const [cUsername, setCUsername] = useState('')
  const [cDisplayName, setCDisplayName] = useState('')
  const [cPassword, setCPassword] = useState('')
  const [cEmail, setCEmail] = useState('')
  // Sengaja kosong, bukan 'USER': akun pasien yang lupa diubah perannya akan
  // melihat seluruh direktori karyawan.
  const [cRole, setCRole] = useState<'' | 'USER' | 'PASIEN'>('')

  const [editUser, setEditUser] = useState<AdminUser | null>(null)
  const [eUsername, setEUsername] = useState('')
  const [eDisplayName, setEDisplayName] = useState('')
  const [eEmail, setEEmail] = useState('')

  const [pwUser, setPwUser] = useState<AdminUser | null>(null)
  const [pw1, setPw1] = useState('')
  const [pw2, setPw2] = useState('')
  const [delUser, setDelUser] = useState<AdminUser | null>(null)
  const [delConfirm, setDelConfirm] = useState('')

  const [saving, setSaving] = useState(false)
  const [ctx, setCtx] = useState<{ u: AdminUser; x: number; y: number } | null>(null)

  // Dipakai bersama oleh tabel (desktop) dan kartu (mobile) -- jangan duplikasi.
  const actionButtons = (u: AdminUser, locked: boolean, deleted: boolean, isMod: boolean) => (
    <div className="flex items-center justify-end gap-1.5 flex-wrap">
      <button disabled={locked} onClick={() => openEdit(u)} className={actBtn}>Edit</button>
      <button disabled={locked} onClick={() => toggleActive(u)} className={actBtn}>{u.isActive ? 'Deactivate' : 'Activate'}</button>
      {u.accountType === 'AGENT' || u.accountType === 'SUPERVISOR' ? (
        <span className="px-2 py-0.5 rounded-full text-xs bg-gray-100 text-gray-600">
          {u.accountType}
        </span>
      ) : (
        <select
          disabled={locked}
          value={(u.accountType as string) ?? 'USER'}
          onChange={(e) => ubahPeran(u, e.target.value as 'USER' | 'ADMIN' | 'PASIEN')}
          className="px-2 py-1 text-xs border border-gray-200 rounded-lg text-gray-700 bg-white disabled:opacity-40"
        >
          <option value="USER">Staff</option>
          <option value="ADMIN">Admin</option>
          <option value="PASIEN">Patient</option>
        </select>
      )}
      <button disabled={deleted || isMod || busyId === u.id} onClick={() => { setPwUser(u); setPw1(''); setPw2(''); setError(null) }} className={actBtn}>Password</button>
      <button disabled={locked} onClick={() => { setDelUser(u); setDelConfirm(''); setError(null) }} className={actBtnDanger}>Delete</button>
    </div>
  )
  const isAdmin = me?.accountType === 'ADMIN' || me?.accountType === 'MODERATOR'

  const load = async () => {
    setLoading(true); setError(null)
    try {
      const { data } = await adminApi.listUsers({ page, limit: PAGE_SIZE, search: search || undefined })
      setUsers(data.users ?? []); setTotal(data.total ?? 0)
    } catch { setError('Failed to load user list') } finally { setLoading(false) }
  }
  const loadStats = async () => {
    try { const { data } = await adminApi.stats(); setStats(data ?? {}) } catch { /* opsional */ }
  }

  useEffect(() => { if (isAdmin) load() /* eslint-disable-next-line */ }, [page, isAdmin])
  useEffect(() => { if (isAdmin) loadStats() }, [isAdmin])

  const refresh = async () => { await load(); await loadStats() }

  const onSearch = () => { setPage(1); load() }

  const toggleActive = async (u: AdminUser) => {
    if (u.id === me?.id) return
    if (u.isActive && !confirm(`Deactivate ${u.displayName}? They will not be able to log in.`)) return
    setBusyId(u.id)
    try {
      if (u.isActive) await adminApi.deactivate(u.id); else await adminApi.activate(u.id)
      await refresh()
    } catch (e) { setError(errMsg(e, 'Action failed')) } finally { setBusyId(null) }
  }

  // Pemilih tiga nilai menggantikan sakelar dua arah. Jalur lama
  // adminApi.setAdmin sudah dicabut dari UI: ia memanggil /set-admin yang
  // tidak memeriksa peran PASIEN, sehingga pasien bisa dijadikan ADMIN
  // tanpa melewati penjaga /account-type. Dropdown di baris tabel dan
  // menu klik-kanan kini sama-sama memakai ubahPeran di bawah.
  const ubahPeran = async (u: AdminUser, peran: 'USER' | 'ADMIN' | 'PASIEN') => {
    if (u.id === me?.id) return
    if (peran === (u.accountType as string)) return
    const label = peran === 'ADMIN' ? 'an administrator' : peran === 'PASIEN' ? 'a patient' : 'staff'
    if (!confirm(`Change ${u.displayName} to ${label}?`)) return
    setBusyId(u.id)
    try {
      await adminApi.setAccountType(u.id, peran)
      await refresh()
    } catch (e) { setError(errMsg(e, 'Action failed')) } finally { setBusyId(null) }
  }


  const submitCreate = async () => {
    if (!cRole) return
    setSaving(true); setError(null)
    try {
      const { data } = await adminApi.createUser({
        username: cUsername.trim(),
        displayName: cDisplayName.trim(),
        password: cPassword,
        accountType: cRole,
        ...(cEmail.trim() ? { email: cEmail.trim() } : {})
      })
      setShowCreate(false)
      setCUsername(''); setCDisplayName(''); setCPassword(''); setCEmail(''); setCRole('')
      await refresh()
      // Server versi lama mengabaikan peran dan diam-diam membuat akun staf.
      if (data?.user?.accountType !== cRole) {
        setError(`${cDisplayName.trim()} was created with the wrong role. Set the role in the list before sharing the login.`)
      }
    } catch (e) { setError(errMsg(e, 'Failed to create user')) } finally { setSaving(false) }
  }

  const openEdit = (u: AdminUser) => {
    setEditUser(u); setEUsername(u.username); setEDisplayName(u.displayName); setEEmail(u.email ?? '')
    setError(null)
  }

  const submitEdit = async () => {
    if (!editUser) return
    setSaving(true); setError(null)
    const payload: { displayName?: string; username?: string; email?: string | null } = {}
    if (eDisplayName.trim() !== editUser.displayName) payload.displayName = eDisplayName.trim()
    if (eUsername.trim() !== editUser.username) payload.username = eUsername.trim()
    const newEmail = eEmail.trim() ? eEmail.trim() : null
    if (newEmail !== (editUser.email ?? null)) payload.email = newEmail
    if (Object.keys(payload).length === 0) { setEditUser(null); setSaving(false); return }
    try {
      await adminApi.updateUser(editUser.id, payload)
      setEditUser(null); await refresh()
    } catch (e) { setError(errMsg(e, 'Failed to save')) } finally { setSaving(false) }
  }

  const submitPassword = async () => {
    if (!pwUser || pw1.length < 8 || pw1 !== pw2) return
    setSaving(true); setError(null)
    const self = pwUser.id === me?.id
    try {
      await adminApi.setPassword(pwUser.id, pw1)
      setPwUser(null); setPw1(''); setPw2('')
      if (self) {
        // Sesi sendiri sudah dicabut backend -> keluar eksplisit, jangan
        // menunggu 401 memicu refresh-loop di interceptor.
        await logout()
        navigate({ to: '/login' })
        return
      }
      await refresh()
    } catch (e) { setError(errMsg(e, 'Failed to change password')) } finally { setSaving(false) }
  }

  const submitDelete = async () => {
    if (!delUser || delConfirm !== delUser.username) return
    setSaving(true); setError(null)
    try {
      await adminApi.deleteUser(delUser.id)
      setDelUser(null); setDelConfirm(''); await refresh()
    } catch (e) { setError(errMsg(e, 'Failed to delete')) } finally { setSaving(false) }
  }

  if (!isAdmin) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center bg-gray-50 gap-3">
        <div className="text-gray-900 text-lg font-medium">Access denied</div>
        <div className="text-gray-500 text-sm">This page is for administrators only.</div>
        <button onClick={() => navigate({ to: '/' })} className="mt-2 px-4 py-2 bg-[#4aa3df] text-white rounded-lg text-sm">Back to chat</button>
      </div>
    )
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const inputCls = 'w-full px-3 py-2 bg-white border border-gray-200 rounded-lg text-sm text-gray-900 placeholder-gray-400 focus:outline-none focus:border-[#4aa3df]'

  return (
    <div className="w-full h-full overflow-y-auto bg-gray-50">
      <div className="flex items-center justify-between px-6 py-4 bg-white border-b border-gray-200">
        <h1 className="text-lg font-semibold text-gray-900">Admin Dashboard</h1>
        <div className="flex items-center gap-2">
          <button onClick={() => { setShowCreate(true); setError(null) }} className="px-3 py-1.5 text-sm bg-[#4aa3df] hover:bg-[#3a92ce] text-white rounded-lg">+ Add user</button>
          <button onClick={() => navigate({ to: '/' })} className="px-3 py-1.5 text-sm text-gray-600 hover:text-gray-900 border border-gray-200 rounded-lg">Back to chat</button>
        </div>
      </div>

      <div className="px-6 py-4 grid grid-cols-2 md:grid-cols-5 gap-3">
        {[['Total users', stats.totalUsers], ['Active users', stats.activeUsers], ['Total messages', stats.totalMessages], ['Percakapan', stats.totalConversations], ['Active sessions', stats.activeSessions]].map(([label, val]) => (
          <div key={String(label)} className="bg-white border border-gray-200 rounded-xl px-4 py-3">
            <div className="text-xs text-gray-500">{label}</div>
            <div className="text-xl font-semibold text-gray-900">{val ?? '—'}</div>
          </div>
        ))}
      </div>

      <div className="px-6 pb-6">
        <div className="flex items-center gap-2 mb-3">
          <input value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && onSearch()} placeholder="Search username or name..." className={`max-w-sm ${inputCls}`} />
          <button onClick={onSearch} className="px-4 py-2 bg-[#4aa3df] hover:bg-[#3a92ce] text-white rounded-lg text-sm">Search</button>
        </div>

        {error && <div className="mb-3 px-3 py-2 bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg">{error}</div>}

        <div className="hidden md:block bg-white border border-gray-200 rounded-xl overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-gray-500 text-xs uppercase tracking-wide">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium">Name</th>
                <th className="text-left px-4 py-2.5 font-medium">Username</th>
                <th className="text-left px-4 py-2.5 font-medium">Email</th>
                <th className="text-left px-4 py-2.5 font-medium">Role</th>
                <th className="text-left px-4 py-2.5 font-medium">Status</th>
                <th className="text-right px-4 py-2.5 font-medium">Messages</th>
                <th className="text-right px-4 py-2.5 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading && <tr><td colSpan={7} className="px-4 py-6 text-center text-gray-400">Loading...</td></tr>}
              {!loading && users.length === 0 && <tr><td colSpan={7} className="px-4 py-6 text-center text-gray-400">No users</td></tr>}
              {!loading && users.map((u) => {
                const self = u.id === me?.id
                const deleted = u.username.startsWith('deleted_')
                const isMod = u.accountType === 'MODERATOR'
                const locked = self || deleted || isMod || busyId === u.id
                return (
                  <tr key={u.id} className="border-t border-gray-100 hover:bg-gray-50">
                    <td className="px-4 py-2.5 text-gray-900">
                      <div
                        className="flex items-center gap-2.5 cursor-context-menu"
                        onContextMenu={(e) => { e.preventDefault(); setCtx({ u, x: e.clientX, y: e.clientY }) }}
                      >
                        <Avatar userId={u.id} name={u.displayName} avatarVersion={u.avatarVersion} fallback="silhouette" className="w-8 h-8 rounded-full flex-shrink-0" />
                        <span className="truncate">
                          {u.displayName}
                          {self && <span className="ml-2 text-xs text-gray-400">(Anda)</span>}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-gray-600">{u.username}</td>
                    <td className="px-4 py-2.5 text-gray-600">{u.email ?? '—'}</td>
                    <td className="px-4 py-2.5">
                      <span className={`px-2 py-0.5 rounded-full text-xs ${u.accountType === 'MODERATOR' ? 'bg-amber-50 text-amber-700 font-semibold' : u.accountType === 'ADMIN' ? 'bg-blue-50 text-blue-700' : 'bg-gray-100 text-gray-600'}`}>{u.accountType ?? 'USER'}</span>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-2">
                        <span className={`w-2 h-2 rounded-full ${STATUS_DOT[u.status] ?? 'bg-gray-400'}`} />
                        <span className={u.isActive ? 'text-gray-600' : 'text-red-600'}>{u.isActive ? 'Active' : 'Inactive'}</span>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-right text-gray-500">{u._count?.messages ?? '—'}</td>
                    <td className="px-4 py-2.5">
                      {actionButtons(u, locked, deleted, isMod)}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        <div className="md:hidden flex flex-col gap-2">
          {loading && <div className="px-4 py-6 text-center text-gray-400 text-sm">Loading...</div>}
          {!loading && users.length === 0 && <div className="px-4 py-6 text-center text-gray-400 text-sm">No users</div>}
          {!loading && users.map((u) => {
            const self = u.id === me?.id
            const deleted = u.username.startsWith('deleted_')
            const isMod = u.accountType === 'MODERATOR'
            const locked = self || deleted || isMod || busyId === u.id
            return (
              <div key={u.id} className="bg-white border border-gray-200 rounded-xl p-3">
                <div className="flex items-center gap-3">
                  <Avatar userId={u.id} name={u.displayName} avatarVersion={u.avatarVersion} fallback="silhouette" className="w-10 h-10 rounded-full flex-shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="font-medium text-gray-900 truncate">{u.displayName}</span>
                      {self && <span className="text-xs text-gray-400 flex-shrink-0">(Anda)</span>}
                    </div>
                    <div className="text-xs text-gray-500 truncate">@{u.username}</div>
                  </div>
                  <span className={`px-2 py-0.5 rounded-full text-xs flex-shrink-0 ${u.accountType === 'MODERATOR' ? 'bg-amber-50 text-amber-700 font-semibold' : u.accountType === 'ADMIN' ? 'bg-blue-50 text-blue-700' : 'bg-gray-100 text-gray-600'}`}>{u.accountType ?? 'USER'}</span>
                </div>
                <div className="flex items-center gap-3 mt-2.5 text-xs text-gray-500">
                  <span className="flex items-center gap-1.5">
                    <span className={`w-2 h-2 rounded-full ${STATUS_DOT[u.status] ?? 'bg-gray-400'}`} />
                    <span className={u.isActive ? 'text-gray-600' : 'text-red-600'}>{u.isActive ? 'Active' : 'Inactive'}</span>
                  </span>
                  <span>{u._count?.messages ?? 0} messages</span>
                  {u.email && <span className="truncate">{u.email}</span>}
                </div>
                <div className="mt-3 pt-2.5 border-t border-gray-100">
                  {actionButtons(u, locked, deleted, isMod)}
                </div>
              </div>
            )
          })}
        </div>

        <div className="flex items-center justify-between mt-3 text-sm text-gray-500">
          <div>Total {total} users</div>
          <div className="flex items-center gap-2">
            <button disabled={page <= 1 || loading} onClick={() => setPage((p) => Math.max(1, p - 1))} className="px-3 py-1.5 border border-gray-200 rounded-lg disabled:opacity-40 disabled:cursor-not-allowed hover:bg-white">Sebelumnya</button>
            <span>Hal {page} / {totalPages}</span>
            <button disabled={page >= totalPages || loading} onClick={() => setPage((p) => p + 1)} className="px-3 py-1.5 border border-gray-200 rounded-lg disabled:opacity-40 disabled:cursor-not-allowed hover:bg-white">Berikutnya</button>
          </div>
        </div>
      </div>

      {showCreate && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={() => !saving && setShowCreate(false)}>
          <div className="bg-white rounded-xl w-96 p-5" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-base font-semibold text-gray-900 mb-4">Add user</h2>
            <div className="flex flex-col gap-3">
              <div><label className="text-xs text-gray-500">Display name</label><input value={cDisplayName} onChange={(e) => setCDisplayName(e.target.value)} className={inputCls} /></div>
              <div><label className="text-xs text-gray-500">Username (min 3)</label><input value={cUsername} onChange={(e) => setCUsername(e.target.value)} className={inputCls} /></div>
              <div><label className="text-xs text-gray-500">Password (min 8)</label><input type="password" value={cPassword} onChange={(e) => setCPassword(e.target.value)} className={inputCls} /></div>
              <div><label className="text-xs text-gray-500">Email (opsional)</label><input value={cEmail} onChange={(e) => setCEmail(e.target.value)} className={inputCls} /></div>
              <div>
                <label className="text-xs text-gray-500">Role</label>
                <select value={cRole} onChange={(e) => setCRole(e.target.value as '' | 'USER' | 'PASIEN')} className={inputCls}>
                  <option value="" disabled>Choose a role</option>
                  <option value="USER">Staff - sees all staff</option>
                  <option value="PASIEN">Patient - sees only assigned staff</option>
                </select>
              </div>
            </div>
            {error && <div className="mt-3 text-sm text-red-600">{error}</div>}
            <div className="flex justify-end gap-2 mt-5">
              <button disabled={saving} onClick={() => setShowCreate(false)} className="px-3 py-1.5 text-sm border border-gray-200 rounded-lg text-gray-600">Cancel</button>
              <button disabled={saving || !cRole || !cUsername.trim() || !cDisplayName.trim() || cPassword.length < 8} onClick={submitCreate} className="px-4 py-1.5 text-sm bg-[#4aa3df] hover:bg-[#3a92ce] text-white rounded-lg disabled:opacity-40">{saving ? 'Saving...' : 'Save'}</button>
            </div>
          </div>
        </div>
      )}

      {editUser && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={() => !saving && setEditUser(null)}>
          <div className="bg-white rounded-xl w-96 p-5" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-base font-semibold text-gray-900 mb-4">Edit {editUser.displayName}</h2>
            <div className="flex flex-col gap-3">
              <div><label className="text-xs text-gray-500">Display name</label><input value={eDisplayName} onChange={(e) => setEDisplayName(e.target.value)} className={inputCls} /></div>
              <div><label className="text-xs text-gray-500">Username</label><input value={eUsername} onChange={(e) => setEUsername(e.target.value)} className={inputCls} /></div>
              <div><label className="text-xs text-gray-500">Email (leave blank to remove)</label><input value={eEmail} onChange={(e) => setEEmail(e.target.value)} className={inputCls} /></div>
            </div>
            {error && <div className="mt-3 text-sm text-red-600">{error}</div>}
            <div className="flex justify-end gap-2 mt-5">
              <button disabled={saving} onClick={() => setEditUser(null)} className="px-3 py-1.5 text-sm border border-gray-200 rounded-lg text-gray-600">Cancel</button>
              <button disabled={saving} onClick={submitEdit} className="px-4 py-1.5 text-sm bg-[#4aa3df] hover:bg-[#3a92ce] text-white rounded-lg disabled:opacity-40">{saving ? 'Saving...' : 'Save'}</button>
            </div>
          </div>
        </div>
      )}

      {pwUser && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={() => !saving && setPwUser(null)}>
          <div className="bg-white rounded-xl w-96 p-5" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-base font-semibold text-gray-900 mb-2">Change password</h2>
            <p className="text-sm text-gray-600 mb-3">
              New password for <b>{pwUser.displayName}</b>.{' '}
              {pwUser.id === me?.id
                ? <span className="text-red-600">All your sessions will be revoked &mdash; you will be logged out immediately.</span>
                : <>All their sessions will be revoked; they must log in again.</>}
            </p>
            <div className="flex flex-col gap-3">
              <div><label className="text-xs text-gray-500">New password (min 8)</label><input type="password" value={pw1} onChange={(e) => setPw1(e.target.value)} className={inputCls} /></div>
              <div><label className="text-xs text-gray-500">Repeat password</label><input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} className={inputCls} /></div>
            </div>
            {pw1.length > 0 && pw1.length < 8 && <div className="mt-2 text-xs text-red-600">Minimal 8 karakter (sekarang {pw1.length})</div>}
            {pw1.length >= 8 && pw2.length > 0 && pw1 !== pw2 && <div className="mt-2 text-xs text-red-600">Passwords do not match</div>}
            {error && <div className="mt-3 text-sm text-red-600">{error}</div>}
            <div className="flex justify-end gap-2 mt-5">
              <button disabled={saving} onClick={() => setPwUser(null)} className="px-3 py-1.5 text-sm border border-gray-200 rounded-lg text-gray-600">Cancel</button>
              <button disabled={saving || pw1.length < 8 || pw1 !== pw2} onClick={submitPassword} className="px-4 py-1.5 text-sm bg-[#4aa3df] hover:bg-[#3a92ce] text-white rounded-lg disabled:opacity-40">{saving ? 'Saving...' : 'Save password'}</button>
            </div>
          </div>
        </div>
      )}

      {delUser && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={() => !saving && setDelUser(null)}>
          <div className="bg-white rounded-xl w-96 p-5" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-base font-semibold text-gray-900 mb-2">Delete user</h2>
            <p className="text-sm text-gray-600 mb-3">
              The identity <b>{delUser.displayName}</b> will be permanently destroyed and all their sessions revoked.
              Message history remains, shown as &quot;Deleted user&quot;. Tindakan ini <b>cannot be undone</b>.
            </p>
            <label className="text-xs text-gray-500">Type <b>{delUser.username}</b> to confirm</label>
            <input value={delConfirm} onChange={(e) => setDelConfirm(e.target.value)} className={inputCls} />
            {error && <div className="mt-3 text-sm text-red-600">{error}</div>}
            <div className="flex justify-end gap-2 mt-5">
              <button disabled={saving} onClick={() => setDelUser(null)} className="px-3 py-1.5 text-sm border border-gray-200 rounded-lg text-gray-600">Cancel</button>
              <button disabled={saving || delConfirm !== delUser.username} onClick={submitDelete} className="px-4 py-1.5 text-sm bg-red-600 hover:bg-red-700 text-white rounded-lg disabled:opacity-40">{saving ? 'Deleting...' : 'Delete permanently'}</button>
            </div>
          </div>
        </div>
      )}

      {ctx && (
        <UserContextMenu
          u={ctx.u}
          x={ctx.x}
          y={ctx.y}
          isSelf={ctx.u.id === me?.id}
          onClose={() => setCtx(null)}
          onEdit={() => openEdit(ctx.u)}
          onToggleActive={() => toggleActive(ctx.u)}
          onRole={(peran) => ubahPeran(ctx.u, peran)}
          onPassword={() => { setPwUser(ctx.u); setPw1(''); setPw2(''); setError(null) }}
          onDelete={() => { setDelUser(ctx.u); setDelConfirm(''); setError(null) }}
        />
      )}
    </div>
  )
}
