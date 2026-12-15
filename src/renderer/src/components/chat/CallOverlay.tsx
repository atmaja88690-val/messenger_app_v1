import { useState } from 'react' // PILIH-PERANGKAT
import React, { useEffect, useRef } from 'react'
import { useCallStore } from '../../stores/call.store'
import { callService } from '../../services/call.service' // PILIH-PERANGKAT
import { IconMic, IconMicOff, IconVideo, IconVideoOff, IconPhoneOff, IconSpeaker, IconEarpiece } from './CallIcons'

export default function CallOverlay(): React.JSX.Element | null {
  const phase = useCallStore((s) => s.phase)
  const peer = useCallStore((s) => s.peer)
  const callType = useCallStore((s) => s.callType)
  const localStream = useCallStore((s) => s.localStream)
  const remoteStream = useCallStore((s) => s.remoteStream)
  const micOn = useCallStore((s) => s.micOn)
  const camOn = useCallStore((s) => s.camOn)
  const speakerOn = useCallStore((s) => s.speakerOn)
  const error = useCallStore((s) => s.error)
  const reconnecting = useCallStore((s) => s.reconnecting)
  const accept = useCallStore((s) => s.accept)
  const reject = useCallStore((s) => s.reject)
  const hangup = useCallStore((s) => s.hangup)
  const toggleMic = useCallStore((s) => s.toggleMic)
  const toggleCam = useCallStore((s) => s.toggleCam)
  const toggleSpeaker = useCallStore((s) => s.toggleSpeaker)
  // PILIH-PERANGKAT (15 Des 2026)
  const [panelPerangkat, setPanelPerangkat] = useState(false)
  const [daftarMik, setDaftarMik] = useState<MediaDeviceInfo[]>([])
  const [daftarKamera, setDaftarKamera] = useState<MediaDeviceInfo[]>([])
  const [aktifMik, setAktifMik] = useState<string | undefined>(undefined)
  const [aktifKamera, setAktifKamera] = useState<string | undefined>(undefined)
  const bukaPerangkat = async (): Promise<void> => {
    if (panelPerangkat) { setPanelPerangkat(false); return }
    const [m, k] = await Promise.all([callService.listDevices('audioinput'), callService.listDevices('videoinput')])
    setDaftarMik(m)
    setDaftarKamera(k)
    setAktifMik(callService.activeDeviceId('audioinput'))
    setAktifKamera(callService.activeDeviceId('videoinput'))
    setPanelPerangkat(true)
  }
  const pilihPerangkat = async (kind: 'audioinput' | 'videoinput', id: string): Promise<void> => {
    const ok = await callService.switchDevice(kind, id)
    if (!ok) return
    if (kind === 'audioinput') setAktifMik(callService.activeDeviceId('audioinput'))
    else setAktifKamera(callService.activeDeviceId('videoinput'))
  }

  const localRef = useRef<HTMLVideoElement>(null)
  const remoteRef = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    if (localRef.current !== null && localStream !== null) {
      localRef.current.srcObject = localStream
    }
  }, [localStream, phase])

  useEffect(() => {
    if (remoteRef.current !== null && remoteStream !== null) {
      remoteRef.current.srcObject = remoteStream
    }
  }, [remoteStream, phase])

  if (phase === 'idle') return null

  const isVideo = callType === 'VIDEO'
  const name = peer?.displayName ?? 'User'
  const isActiveOrCalling = phase === 'calling' || phase === 'active'

  const label =
    phase === 'calling' ? 'Calling...'
      : phase === 'ringing' ? (isVideo ? 'Incoming video call' : 'Incoming voice call')
      : phase === 'active' ? (reconnecting ? 'Reconnecting...' : 'Connected')
      : 'Call ended'

  const speakerLabel = speakerOn ? 'Switch to earpiece' : 'Switch to speaker'

  // Video yang sudah/sedang berjalan -> layar penuh. Ringing (video/voice) dan voice call -> kartu.
  const useFullscreenVideo = isVideo && isActiveOrCalling

  if (useFullscreenVideo) {
    return (
      <div className="fixed inset-0 z-50 bg-black">
        <video ref={remoteRef} autoPlay playsInline className="h-full w-full object-cover" />
        <video
          ref={localRef}
          autoPlay
          playsInline
          muted
          className="absolute right-4 top-4 h-32 w-24 rounded-lg border border-white/20 object-cover shadow-lg sm:h-40 sm:w-28"
        />

        <div className="absolute left-0 right-0 top-0 flex flex-col items-center gap-1 bg-gradient-to-b from-black/70 to-transparent px-4 pb-8 pt-4 text-white">
          <h3 className="text-lg font-semibold">{name}</h3>
          <p className="text-sm text-slate-200">{label}</p>
          {reconnecting && (
            <span className="mt-1 flex items-center gap-1.5 rounded-full bg-amber-600/90 px-3 py-1 text-xs font-medium">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />
              Reconnecting...
            </span>
          )}
        </div>

        {error !== null && (
          <p className="absolute left-1/2 top-24 -translate-x-1/2 rounded-lg bg-red-900/80 px-3 py-2 text-center text-sm text-red-100">
            {error}
          </p>
        )}

        <div className="absolute bottom-0 left-0 right-0 flex items-center justify-center gap-4 bg-gradient-to-t from-black/70 to-transparent px-4 pb-[calc(2rem+var(--safe-bottom))] pt-10">
          <button
            type="button"
            onClick={toggleMic}
            aria-label={micOn ? 'Mute microphone' : 'Unmute microphone'}
            className={'flex h-14 w-14 items-center justify-center rounded-full text-white ' + (micOn ? 'bg-white/20 hover:bg-white/30' : 'bg-red-600 hover:bg-red-500')}
          >
            {micOn ? <IconMic /> : <IconMicOff />}
          </button>
          <button
            type="button"
            onClick={toggleCam}
            aria-label={camOn ? 'Turn off camera' : 'Turn on camera'}
            className={'flex h-14 w-14 items-center justify-center rounded-full text-white ' + (camOn ? 'bg-white/20 hover:bg-white/30' : 'bg-red-600 hover:bg-red-500')}
          >
            {camOn ? <IconVideo /> : <IconVideoOff />}
          </button>
          <button
            type="button"
            onClick={() => { void toggleSpeaker() }}
            aria-label={speakerLabel}
            title={speakerLabel}
            className={'flex h-14 w-14 items-center justify-center rounded-full text-white ' + (speakerOn ? 'bg-white/40 hover:bg-white/50' : 'bg-white/20 hover:bg-white/30')}
          >
            {speakerOn ? <IconSpeaker /> : <IconEarpiece />}
          </button>
          {/* PILIH-PERANGKAT: kamera & mikrofon */}
          <div className="relative">
            <button
              type="button"
              onClick={() => { void bukaPerangkat() }}
              aria-label="Choose camera and microphone"
              title="Choose camera and microphone"
              className={'flex h-14 w-14 items-center justify-center rounded-full text-white ' + (panelPerangkat ? 'bg-white/40 hover:bg-white/50' : 'bg-white/20 hover:bg-white/30')}
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 7h-9" /><path d="M14 17H5" /><circle cx="17" cy="17" r="3" /><circle cx="7" cy="7" r="3" /></svg>
            </button>
            {panelPerangkat && (
              <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-3 w-72 max-w-[calc(100vw-2rem)] max-h-80 overflow-auto rounded-xl bg-gray-900/95 text-white text-sm shadow-xl p-2">
                <div className="px-3 pt-1 pb-1 text-xs uppercase tracking-wide text-gray-400">Camera</div>
                {daftarKamera.length === 0 && <div className="px-3 py-1.5 text-gray-400">No camera found</div>}
                  {daftarKamera.map((d, i) => (
                    <button
                      key={d.deviceId}
                      type="button"
                      onClick={() => { void pilihPerangkat('videoinput', d.deviceId) }}
                      className={'block w-full text-left px-3 py-1.5 rounded-lg truncate ' + (d.deviceId === aktifKamera ? 'bg-blue-600 text-white' : 'hover:bg-white/10')}
                    >
                      {d.label || 'Camera ' + (i + 1)}
                    </button>
                  ))}
                <div className="px-3 pt-3 pb-1 text-xs uppercase tracking-wide text-gray-400">Microphone</div>
                {daftarMik.length === 0 && <div className="px-3 py-1.5 text-gray-400">No microphone found</div>}
                  {daftarMik.map((d, i) => (
                    <button
                      key={d.deviceId}
                      type="button"
                      onClick={() => { void pilihPerangkat('audioinput', d.deviceId) }}
                      className={'block w-full text-left px-3 py-1.5 rounded-lg truncate ' + (d.deviceId === aktifMik ? 'bg-blue-600 text-white' : 'hover:bg-white/10')}
                    >
                      {d.label || 'Microphone ' + (i + 1)}
                    </button>
                  ))}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={hangup}
            aria-label="End call"
            className="flex h-16 w-16 items-center justify-center rounded-full bg-red-600 text-white hover:bg-red-500"
          >
            <IconPhoneOff />
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
      <div className="w-[420px] max-w-[92vw] rounded-2xl bg-slate-800 p-6 text-white shadow-2xl">
        <div className="mb-4 text-center">
          <h3 className="text-xl font-semibold">{name}</h3>
          <p className="text-sm text-slate-300">{label}</p>
          {reconnecting && phase === 'active' && (
            <span className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-amber-600/90 px-3 py-1 text-xs font-medium">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />
              Reconnecting...
            </span>
          )}
        </div>

        <video ref={remoteRef} autoPlay playsInline className="hidden" />
        <video ref={localRef} autoPlay playsInline muted className="hidden" />

        {error !== null && (
          <p className="mb-3 rounded-lg bg-red-900/60 p-2 text-center text-sm text-red-200">{error}</p>
        )}

        <div className="flex items-center justify-center gap-3">
          {phase === 'ringing' && (
            <>
              <button
                type="button"
                onClick={() => { void accept() }}
                className="rounded-full bg-green-600 px-6 py-3 font-medium hover:bg-green-500"
              >
                Accept
              </button>
              <button
                type="button"
                onClick={reject}
                className="rounded-full bg-red-600 px-6 py-3 font-medium hover:bg-red-500"
              >
                Decline
              </button>
            </>
          )}

          {isActiveOrCalling && (
            <>
              <button
                type="button"
                onClick={toggleMic}
                aria-label={micOn ? 'Mute microphone' : 'Unmute microphone'}
                className={'rounded-full px-4 py-3 ' + (micOn ? 'bg-slate-600 hover:bg-slate-500' : 'bg-red-600 hover:bg-red-500')}
              >
                {micOn ? <IconMic /> : <IconMicOff />}
              </button>
              <button
                type="button"
                onClick={() => { void toggleSpeaker() }}
                aria-label={speakerLabel}
                title={speakerLabel}
                className={'rounded-full px-4 py-3 ' + (speakerOn ? 'bg-slate-400 hover:bg-slate-300 text-slate-900' : 'bg-slate-600 hover:bg-slate-500')}
              >
                {speakerOn ? <IconSpeaker /> : <IconEarpiece />}
              </button>
              <button
                type="button"
                onClick={hangup}
                className="rounded-full bg-red-600 px-6 py-3 font-medium hover:bg-red-500"
              >
                <IconPhoneOff />
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
