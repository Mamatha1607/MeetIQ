
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { saveLiveMeeting } from '../services/meetings'
import {
  Mic,
  MicOff,
  Monitor,
  Square,
  Pause,
  Play,
  Download,
  AudioLines,
  AlertCircle,
  Radio,
  ShieldCheck,
  LoaderCircle,
} from 'lucide-react'

// ==========================================
// TYPES
// ==========================================

type RecordingMode = 'microphone' | 'meeting'

type RecordingStatus =
  | 'idle'
  | 'connecting'
  | 'recording'
  | 'paused'
  | 'stopping'
  | 'completed'

type TranscriptSegment = {
  id: string
  text: string
  timestamp: number
  speaker?: string
}

// ==========================================
// CONFIGURATION
// ==========================================

const WS_URL =
  import.meta.env.VITE_LIVE_WS_URL ||
  'ws://localhost:8000/ws/live'

const AUDIO_CHUNK_INTERVAL = 1000

// ==========================================
// UTILITIES
// ==========================================

function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const remainingSeconds = total % 60

  return [hours, minutes, remainingSeconds]
    .map(value => String(value).padStart(2, '0'))
    .join(':')
}

function getSupportedMimeType(): string | undefined {
  const types = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
  ]

  return types.find(type =>
    MediaRecorder.isTypeSupported(type)
  )
}

function downloadFile(url: string, filename: string) {
  const link = document.createElement('a')

  link.href = url
  link.download = filename

  document.body.appendChild(link)
  link.click()
  link.remove()
}

// ==========================================
// LIVE MEETING PAGE
// ==========================================

export default function LiveMeeting() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [transcriptReady, setTranscriptReady] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const savingRef = useRef(false)
  const saveIdRef = useRef('')
  // Recording state
  const [title, setTitle] = useState('')
  const [mode, setMode] =
    useState<RecordingMode>('meeting')

  const [status, setStatus] =
    useState<RecordingStatus>('idle')

  const [elapsed, setElapsed] = useState(0)
  const [error, setError] = useState('')
  const [consent, setConsent] = useState(false)
  const [connection, setConnection] = useState(false)
  const [isFinalizing, setIsFinalizing] = useState(false)

  // Recording output
  const [audioUrl, setAudioUrl] =
    useState<string | null>(null)

  const [transcript, setTranscript] =
    useState<TranscriptSegment[]>([])

  // Resource references
  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamsRef = useRef<MediaStream[]>([])
  const audioContextRef = useRef<AudioContext | null>(null)
  const socketRef = useRef<WebSocket | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const audioUrlRef = useRef<string | null>(null)
  const transcriptEndRef = useRef<HTMLDivElement | null>(null)

  const mountedRef = useRef(true)
  const sessionRef = useRef(0)
  const finalizationTimerRef = useRef<number | null>(null)

  const isActive =
    status === 'recording' || status === 'paused'

  const isBusy =
    isActive ||
    status === 'connecting' ||
    status === 'stopping' ||
    isFinalizing || saving

  const hasDraft = status === 'completed'


  // ==========================================
  // RECORDING TIMER
  // ==========================================

  useEffect(() => {
    if (status !== 'recording') return

    const timer = window.setInterval(() => {
      setElapsed(previous => previous + 1)
    }, 1000)

    return () => window.clearInterval(timer)
  }, [status])

  // ==========================================
  // TRANSCRIPT AUTO SCROLL
  // ==========================================

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
    })
  }, [transcript])

  // ==========================================
  // RESOURCE CLEANUP
  // ==========================================

  function releaseAudioResources() {
    streamsRef.current.forEach(stream => {
      stream.getTracks().forEach(track => {
        track.onended = null
        track.stop()
      })
    })

    streamsRef.current = []

    const context = audioContextRef.current
    audioContextRef.current = null

    if (context && context.state !== 'closed') {
      void context.close().catch(() => {})
    }
  }

  function clearFinalizationTimer() {
    if (finalizationTimerRef.current !== null) {
      window.clearTimeout(finalizationTimerRef.current)
      finalizationTimerRef.current = null
    }
  }

  function closeSocket() {
    clearFinalizationTimer()

    const socket = socketRef.current
    socketRef.current = null

    if (socket) {
      socket.onopen = null
      socket.onmessage = null
      socket.onerror = null
      socket.onclose = null

      if (
        socket.readyState === WebSocket.OPEN ||
        socket.readyState === WebSocket.CONNECTING
      ) {
        socket.close()
      }
    }

    if (mountedRef.current) {
      setConnection(false)
      setIsFinalizing(false)
    }
  }

  // Cleanup when leaving the page
  useEffect(() => {
    mountedRef.current = true

    return () => {
      mountedRef.current = false
      sessionRef.current += 1

      const recorder = recorderRef.current

      if (recorder && recorder.state !== 'inactive') {
        recorder.ondataavailable = null
        recorder.onstop = null
        recorder.onerror = null
        recorder.stop()
      }

      releaseAudioResources()
      closeSocket()

      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current)
      }
    }
  }, [])

  // Warn before refreshing during a recording
  useEffect(() => {
    if (!isBusy && !hasDraft) return

    function handleBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = ''
    }

    window.addEventListener(
      'beforeunload',
      handleBeforeUnload
    )

    return () => {
      window.removeEventListener(
        'beforeunload',
        handleBeforeUnload
      )
    }
  }, [isBusy, hasDraft])

  // ==========================================
  // WEBSOCKET CONNECTION
  // ==========================================

  function connectWebSocket(mimeType: string) {
    const socket = new WebSocket(WS_URL)

    socketRef.current = socket

    socket.onopen = () => {
      setConnection(true)

      socket.send(
        JSON.stringify({
          type: 'start',
          title: title.trim() || 'Untitled Meeting',
          mode,
          mime_type: mimeType,
        })
      )
    }

    socket.onmessage = event => {
      try {
        const message = JSON.parse(event.data)

        if (
          message.type === 'transcript' &&
          typeof message.text === 'string' &&
          message.text.trim()
        ) {
          const segment: TranscriptSegment = {
            id:
              typeof message.id === 'string'
                ? message.id
                : crypto.randomUUID(),

            text: message.text,

            timestamp:
              typeof message.timestamp === 'number' &&
              Number.isFinite(message.timestamp)
                ? message.timestamp
                : 0,

            speaker:
              typeof message.speaker === 'string'
                ? message.speaker
                : undefined,
          }

          setTranscript(previous => {
            const existingIndex = previous.findIndex(
              item => item.id === segment.id
            )

            if (existingIndex === -1) {
              return [...previous, segment]
            }

            return previous.map(item =>
              item.id === segment.id ? segment : item
            )
          })
        }

        if (message.type === 'error') {
          setError(
            message.message || 'Transcription failed.'
          )
        }

        if (message.type === 'completed') {
          setTranscriptReady(true)
          closeSocket()
        }
      } catch {
        setError(
          'Invalid response from transcription server.'
        )
      }
    }

    socket.onerror = () => {
      setConnection(false)

      setError(
        'Live transcription is unavailable. Your audio can still be recorded locally.'
      )
    }

    socket.onclose = () => {
      clearFinalizationTimer()
      setConnection(false)
      setIsFinalizing(false)
    }

    return socket
  }

  // ==========================================
  // AUDIO CAPTURE
  // ==========================================

  async function createAudioStream(session: number) {
    function registerStream(stream: MediaStream) {
      if (
        !mountedRef.current ||
        session !== sessionRef.current
      ) {
        stream.getTracks().forEach(track => track.stop())

        throw new Error('Recording session canceled.')
      }

      streamsRef.current.push(stream)

      return stream
    }

    let displayStream: MediaStream | null = null

    // Capture Google Meet or Zoom browser tab
    if (mode === 'meeting') {
      if (!navigator.mediaDevices.getDisplayMedia) {
        throw new Error(
          'Meeting tab capture is not supported in this browser.'
        )
      }

      displayStream = registerStream(
        await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: true,
        })
      )

      if (displayStream.getAudioTracks().length === 0) {
        throw new Error(
          'No meeting audio detected. Select the meeting tab and enable Share tab audio.'
        )
      }

      displayStream.getVideoTracks().forEach(track => {
        track.onended = () => {
          if (session !== sessionRef.current) return

          const recorder = recorderRef.current

          if (recorder && recorder.state !== 'inactive') {
            stopRecording()
          } else {
            sessionRef.current += 1
            releaseAudioResources()
            setStatus('idle')
          }
        }
      })
    }

    // Capture user's microphone
    const microphone = registerStream(
      await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
    )

    if (!displayStream) {
      return microphone
    }

    // Combine meeting audio and microphone
    const context = new AudioContext()

    audioContextRef.current = context

    const destination =
      context.createMediaStreamDestination()

    const microphoneSource =
      context.createMediaStreamSource(microphone)

    const meetingSource =
      context.createMediaStreamSource(displayStream)

    const microphoneGain = context.createGain()
    const meetingGain = context.createGain()

    microphoneGain.gain.value = 0.7
    meetingGain.gain.value = 0.7

    const compressor = context.createDynamicsCompressor()

    microphoneSource.connect(microphoneGain)
    meetingSource.connect(meetingGain)

    microphoneGain.connect(compressor)
    meetingGain.connect(compressor)

    compressor.connect(destination)

    await context.resume()

    return registerStream(destination.stream)
  }

  // ==========================================
  // START RECORDING
  // ==========================================

  async function startRecording() {
    if (isBusy || hasDraft) return

    if (!consent) {
      setError(
        'Confirm participant consent before recording.'
      )
      return
    }

    if (
      !navigator.mediaDevices ||
      !window.MediaRecorder
    ) {
      setError(
        'Audio recording is not supported in this browser.'
      )
      return
    }

    const session = ++sessionRef.current

    try {
      setError('')
      setSaveError('')
      setTranscriptReady(false)

      saveIdRef.current = crypto.randomUUID()
      setStatus('connecting')
      setElapsed(0)
      setTranscript([])

      closeSocket()

      chunksRef.current = []

      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current)
        audioUrlRef.current = null
      }

      setAudioUrl(null)

      const stream = await createAudioStream(session)

      if (
        !mountedRef.current ||
        session !== sessionRef.current
      ) {
        return
      }

      const mimeType = getSupportedMimeType()

      const recorder = new MediaRecorder(
        stream,
        mimeType
          ? {
              mimeType,
              audioBitsPerSecond: 64000,
            }
          : undefined
      )

      recorderRef.current = recorder

      let streamedChunks = 0

      // Send audio chunks in their original order
      function flushAudioChunks() {
        const socket = socketRef.current

        if (socket?.readyState !== WebSocket.OPEN) {
          return
        }

        while (
          streamedChunks < chunksRef.current.length
        ) {
          socket.send(
            chunksRef.current[streamedChunks]
          )

          streamedChunks += 1
        }
      }

      // Start live transcription connection
      try {
        const socket = connectWebSocket(
          recorder.mimeType
        )

        socket.addEventListener(
          'open',
          flushAudioChunks
        )
      } catch {
        setError(
          'Unable to connect to transcription server. Recording locally.'
        )
      }

      // Receive recorded audio chunks
      recorder.ondataavailable = event => {
        if (
          event.data.size === 0 ||
          session !== sessionRef.current
        ) {
          return
        }

        chunksRef.current.push(event.data)

        flushAudioChunks()
      }

      // Finalize recording
      recorder.onstop = () => {
        if (
          !mountedRef.current ||
          session !== sessionRef.current
        ) {
          return
        }

        const audioBlob = new Blob(
          chunksRef.current,
          {
            type: recorder.mimeType,
          }
        )

        const url = URL.createObjectURL(audioBlob)

        audioUrlRef.current = url
        setAudioUrl(url)

        const socket = socketRef.current

        if (socket?.readyState === WebSocket.OPEN) {
          flushAudioChunks()

          setIsFinalizing(true)

          socket.send(
            JSON.stringify({
              type: 'stop',
            })
          )

          // Avoid waiting indefinitely for the server
          finalizationTimerRef.current =
            window.setTimeout(() => {
              setError(
                'Transcript finalization timed out. Your recorded audio is still available.'
              )

              closeSocket()
            }, 140000)
        } else {
          closeSocket()
        }

        releaseAudioResources()

        setStatus('completed')
        setConsent(false)
      }

      recorder.onerror = () => {
        setError(
          'An error occurred while recording audio.'
        )

        stopRecording()
      }

      // Generate audio chunks every second
      recorder.start(AUDIO_CHUNK_INTERVAL)

      setStatus('recording')
    } catch (err) {
      if (session !== sessionRef.current) return

      releaseAudioResources()
      closeSocket()

      if (!mountedRef.current) return

      setStatus('idle')

      setError(
        err instanceof Error
          ? err.message
          : 'Unable to start recording.'
      )
    }
  }

  // ==========================================
  // RECORDING CONTROLS
  // ==========================================

  function pauseRecording() {
    const recorder = recorderRef.current

    if (recorder?.state === 'recording') {
      recorder.pause()
      setStatus('paused')
    }
  }

  function resumeRecording() {
    const recorder = recorderRef.current

    if (recorder?.state === 'paused') {
      recorder.resume()
      setStatus('recording')
    }
  }

  function stopRecording() {
    const recorder = recorderRef.current

    if (recorder && recorder.state !== 'inactive') {
      setStatus('stopping')
      recorder.stop()
    }
  }

  // ==========================================
  // EXPORT RECORDING
  // ==========================================

  function downloadRecording() {
    if (!audioUrl) return

    const extension =
      recorderRef.current?.mimeType.includes('mp4')
        ? 'm4a'
        : 'webm'

    const filename =
      title.trim() || 'meetiq-recording'

    downloadFile(
      audioUrl,
      `${filename}.${extension}`
    )
  }

  // ==========================================
  // EXPORT TRANSCRIPT
  // ==========================================

  function downloadTranscript() {
    const content = [
      title.trim() || 'Untitled Meeting',
      'Generated by MeetIQ',
      '',
      ...transcript.map(
        segment =>
          `[${formatTime(segment.timestamp)}] ` +
          `${segment.speaker ? segment.speaker + ': ' : ''}${segment.text}`
      ),
    ].join('\n\n')

    const blob = new Blob([content], {
      type: 'text/plain;charset=utf-8',
    })

    const url = URL.createObjectURL(blob)

    downloadFile(
      url,
      `${title.trim() || 'meetiq'}-transcript.txt`
    )

    window.setTimeout(() => {
      URL.revokeObjectURL(url)
    }, 1000)
  }

  // ==========================================
  // SAVE OR DISCARD
  // ==========================================

  async function saveMeeting() {
    if (savingRef.current || isFinalizing || !transcriptReady || !transcript.length) return
    savingRef.current = true
    setSaving(true)
    setSaveError('')
    try {
      const meeting = await saveLiveMeeting({
        session_id: saveIdRef.current,
        title: title.trim() || 'Untitled Meeting',
        transcript: transcript.map(segment =>
          `${segment.speaker ? segment.speaker + ': ' : ''}${segment.text.trim()}`
        ).join(' '),
        language: 'en',
      })
      void queryClient.invalidateQueries({ queryKey: ['meetings'] })
      if (mountedRef.current) navigate(`/meetings/${meeting.id}`, { replace: true })
    } catch {
      if (mountedRef.current) setSaveError('Save could not be confirmed. Retry Save Meeting to check the same session without creating a duplicate.')
    } finally {
      savingRef.current = false
      if (mountedRef.current) setSaving(false)
    }
  }

  function discardMeeting() {
    if (savingRef.current || isFinalizing) return
    if (!window.confirm('Discard this local recording and transcript? This cannot be undone. If a previous save reached the server, it may already exist in My Meetings.')) return
    closeSocket()
    chunksRef.current = []
    if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current)
    audioUrlRef.current = null
    setAudioUrl(null)
    setTranscript([])
    setTranscriptReady(false)

    setSaveError('')
    setError('')
    setElapsed(0)
    setTitle('')
    setStatus('idle')
  }

  // PAGE UI
  // ==========================================

  return (
    <main className="meetiq-page-enter mx-auto max-w-[1500px] px-5 py-8 text-slate-900 sm:px-9 lg:px-11">

      {/* PAGE HEADER */}

      <div>
        <p className="mb-2 text-sm font-semibold text-indigo-600">
          Workspace / Live Meeting
        </p>

        <h1 className="text-[30px] font-extrabold tracking-tight text-[#15182D] sm:text-[36px]">
          Live Meeting
        </h1>

        <p className="mt-2 text-sm text-slate-500">
          Capture conversations and turn them into
          actionable insights.
        </p>
      </div>

      {/* HERO BANNER */}

      <div className="meetiq-gradient relative mt-8 overflow-hidden rounded-[20px] px-7 py-8 text-white shadow-sm sm:px-9">

        <div className="pointer-events-none absolute -right-12 -top-20 h-60 w-60 rounded-full border-[35px] border-white/10" />

        <div className="pointer-events-none absolute bottom-[-90px] right-32 h-48 w-48 rounded-full bg-white/5" />

        <div className="relative flex flex-wrap items-center justify-between gap-5">

          <div className="flex items-start gap-4">

            <div className="hidden rounded-2xl bg-white/15 p-3 sm:block">
              <AudioLines size={27} />
            </div>

            <div>
              <h2 className="text-[22px] font-extrabold tracking-tight">
                Never miss a conversation.
              </h2>

              <p className="mt-2 max-w-xl text-sm leading-6 text-indigo-100">
                Capture your meetings, follow conversations
                in real time, and focus on what matters.
              </p>
            </div>

          </div>

          <div className="inline-flex items-center gap-2 rounded-xl bg-white/15 px-4 py-2.5 text-xs font-semibold">
            <ShieldCheck size={17} />
            Consent-based recording
          </div>

        </div>
      </div>

      {/* ERROR MESSAGE */}

      {error && (
        <div
          role="alert"
          className="mt-6 flex items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm text-amber-700"
        >
          <AlertCircle size={20} className="shrink-0" />

          <p className="flex-1">{error}</p>

          <button
            type="button"
            onClick={() => setError('')}
            className="text-xs font-semibold hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {hasDraft && (
        <section aria-labelledby="save-heading" className="meetiq-card mt-6 space-y-3 border-indigo-100 p-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0 flex-1">
              <h2 id="save-heading" className="text-lg font-bold text-[#15182D]">
                {isFinalizing ? 'Finalizing transcript...' : 'Recording completed'}
              </h2>
              <p className="mt-1 text-sm text-slate-500">Review your audio and transcript before saving.</p>
              <p className="mt-2 text-xs text-slate-500">{formatTime(elapsed)} · {transcript.length} transcript segments</p>
            </div>
            <div className="flex flex-wrap gap-3">
              <button type="button" disabled={saving || isFinalizing} onClick={discardMeeting} className="rounded-xl border border-slate-200 px-4 py-3 text-sm font-bold text-red-600 hover:bg-red-50 disabled:opacity-50">Discard</button>
              <button type="button" disabled={saving || isFinalizing || !transcriptReady || !transcript.length} onClick={() => void saveMeeting()} className="flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-3 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-50">
                {(saving || isFinalizing) && <LoaderCircle size={16} className="animate-spin" />}
                {saving ? 'Saving...' : 'Save Meeting'}
              </button>
            </div>
          </div>
          {!isFinalizing && (!transcriptReady || !transcript.length) && <p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-700">The transcript is incomplete or empty. Download your audio or transcript before discarding. Saving is disabled.</p>}
          {saveError && <p role="alert" className="text-sm text-red-600">{saveError}</p>}
          <p className="text-xs text-slate-500">Saving generates AI insights and stores the transcript only. Download audio separately to keep it.</p>
        </section>
      )}

      {/* MAIN CONTENT */}

      <div className="mt-8 grid items-start gap-6 xl:grid-cols-[360px_minmax(0,1fr)]">

        {/* RECORDING SETUP */}

        <section className="meetiq-card overflow-hidden">

          {/* SECTION HEADER */}

          <div className="border-b border-slate-100 px-6 py-5">

            <div className="flex items-center gap-3">

              <div className="rounded-xl bg-indigo-50 p-3 text-indigo-600">
                <Mic size={21} />
              </div>

              <div>
                <h2 className="text-[19px] font-bold text-[#15182D]">
                  Recording Setup
                </h2>

                <p className="mt-1 text-xs text-slate-400">
                  Configure your meeting
                </p>
              </div>

            </div>
          </div>

          <div className="space-y-6 p-6">

            {/* MEETING TITLE */}

            <label className="block text-sm font-semibold text-slate-700">

              Meeting Title

              <input
                type="text"
                maxLength={255}
                value={title}
                onChange={event =>
                  setTitle(event.target.value)
                }
                disabled={isBusy || !!saveError}
                placeholder="e.g. Weekly Engineering Sync"
                className="meetiq-input mt-2 text-sm font-normal disabled:opacity-60"
              />

            </label>

            {/* AUDIO SOURCE */}

            <div className="space-y-3">

              <p className="text-sm font-semibold text-slate-700">
                Audio Source
              </p>

              {/* ONLINE MEETING */}

              <button
                type="button"
                aria-pressed={mode === 'meeting'}
                disabled={isBusy}
                onClick={() => setMode('meeting')}
                className={`flex w-full items-center gap-3 rounded-xl border p-4 text-left transition disabled:opacity-60 ${
                  mode === 'meeting'
                    ? 'border-indigo-500 bg-indigo-50'
                    : 'border-[#E8EAF2] hover:bg-[#FAFAFF]'
                }`}
              >

                <div className="rounded-xl bg-white p-2.5 text-indigo-600">
                  <Monitor size={21} />
                </div>

                <div className="flex-1">

                  <p className="text-sm font-bold text-[#15182D]">
                    Online Meeting
                  </p>

                  <p className="mt-1 text-xs text-slate-500">
                    Google Meet or Zoom Web
                  </p>

                </div>

                <span
                  className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                    mode === 'meeting'
                      ? 'border-indigo-600'
                      : 'border-slate-300'
                  }`}
                >
                  {mode === 'meeting' && (
                    <span className="h-2 w-2 rounded-full bg-indigo-600" />
                  )}
                </span>

              </button>

              {/* MICROPHONE */}

              <button
                type="button"
                aria-pressed={mode === 'microphone'}
                disabled={isBusy}
                onClick={() => setMode('microphone')}
                className={`flex w-full items-center gap-3 rounded-xl border p-4 text-left transition disabled:opacity-60 ${
                  mode === 'microphone'
                    ? 'border-indigo-500 bg-indigo-50'
                    : 'border-[#E8EAF2] hover:bg-[#FAFAFF]'
                }`}
              >

                <div className="rounded-xl bg-indigo-50 p-2.5 text-indigo-600">
                  <Mic size={21} />
                </div>

                <div className="flex-1">

                  <p className="text-sm font-bold text-[#15182D]">
                    Microphone
                  </p>

                  <p className="mt-1 text-xs text-slate-500">
                    In-person conversations
                  </p>

                </div>

                <span
                  className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                    mode === 'microphone'
                      ? 'border-indigo-600'
                      : 'border-slate-300'
                  }`}
                >
                  {mode === 'microphone' && (
                    <span className="h-2 w-2 rounded-full bg-indigo-600" />
                  )}
                </span>

              </button>

              {mode === 'meeting' && (
                <div className="rounded-xl bg-indigo-50 px-4 py-3">

                  <p className="text-xs font-bold text-indigo-700">
                    How to connect
                  </p>

                  <p className="mt-1 text-xs leading-5 text-indigo-600">
                    Open your meeting in Chrome, select
                    its browser tab when prompted, and
                    enable Share tab audio.
                  </p>

                </div>
              )}

            </div>

            {/* CONSENT */}

            <label className="flex items-start gap-3 text-xs leading-5 text-slate-500">

              <input
                type="checkbox"
                checked={consent}
                disabled={isBusy}
                onChange={event =>
                  setConsent(event.target.checked)
                }
                className="mt-1 h-4 w-4 shrink-0 accent-indigo-600"
              />

              I have informed participants and obtained
              the required consent to record this meeting.

            </label>

            {/* RECORDING TIMER */}

            <div className="rounded-2xl border border-[#E8EAF2] bg-[#F8F9FD] p-6 text-center">

              <div className="flex items-center justify-center gap-2">

                <Radio
                  size={16}
                  className={
                    status === 'recording'
                      ? 'animate-pulse text-red-500'
                      : status === 'paused'
                        ? 'text-amber-500'
                        : 'text-slate-400'
                  }
                />

                <span className="text-xs font-bold uppercase tracking-wide text-slate-500">
                  {status}
                </span>

              </div>

              <p className="mt-4 font-mono text-[34px] font-extrabold tracking-tight text-[#15182D]">
                {formatTime(elapsed)}
              </p>

              <p className="mt-2 text-xs text-slate-400">
                Recording duration
              </p>

            </div>

            {/* RECORDING CONTROLS */}

            {!isActive ? (

              <button
                type="button"
                onClick={startRecording}
                disabled={!consent || isBusy || hasDraft}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-3.5 text-sm font-bold text-white shadow-sm transition hover:bg-indigo-700 disabled:opacity-50"
              >

                {status === 'connecting' ||
                status === 'stopping' ||
                isFinalizing ? (
                  <LoaderCircle
                    size={18}
                    className="animate-spin"
                  />
                ) : (
                  <Mic size={18} />
                )}

                {status === 'connecting'
                  ? 'Connecting...'
                  : status === 'stopping'
                    ? 'Stopping...'
                    : isFinalizing
                      ? 'Finalizing transcript...'
                      : 'Start Recording'}

              </button>

            ) : (

              <div className="flex gap-3">

                <button
                  type="button"
                  onClick={
                    status === 'paused'
                      ? resumeRecording
                      : pauseRecording
                  }
                  className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-slate-200 px-4 py-3 text-sm font-semibold text-slate-600 transition hover:bg-slate-50"
                >

                  {status === 'paused' ? (
                    <Play size={17} />
                  ) : (
                    <Pause size={17} />
                  )}

                  {status === 'paused'
                    ? 'Resume'
                    : 'Pause'}

                </button>

                <button
                  type="button"
                  onClick={stopRecording}
                  className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-3 text-sm font-bold text-white transition hover:bg-red-700"
                >
                  <Square size={17} />
                  Stop
                </button>

              </div>

            )}

            {/* RECORDED AUDIO */}

            {audioUrl && (

              <div className="space-y-4 border-t border-slate-100 pt-5">

                <p className="text-sm font-bold text-[#15182D]">
                  Recorded Audio
                </p>

                <audio
                  controls
                  src={audioUrl}
                  className="w-full"
                />

                <button
                  type="button"
                  onClick={downloadRecording}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 px-4 py-3 text-sm font-semibold text-indigo-600 transition hover:bg-indigo-50"
                >
                  <Download size={17} />
                  Download Audio
                </button>

                <p className="text-xs leading-5 text-slate-400">
                  Download your recording before leaving
                  this page. It is not yet saved to your
                  meeting library.
                </p>

              </div>

            )}

          </div>
        </section>

        {/* LIVE TRANSCRIPT PANEL */}

        <section className="meetiq-card min-w-0 overflow-hidden">

          {/* TRANSCRIPT HEADER */}

          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 px-6 py-5">

            <div className="flex items-center gap-3">

              <div className="rounded-xl bg-violet-50 p-3 text-violet-600">
                <AudioLines size={22} />
              </div>

              <div>

                <h2 className="text-[19px] font-bold text-[#15182D]">
                  Live Transcript
                </h2>

                <p className="mt-1 text-xs text-slate-400">
                  Your conversation as it happens
                </p>

              </div>

            </div>

            {/* CONNECTION STATUS */}

            <div
              role="status"
              className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-bold ${
                connection
                  ? 'bg-emerald-50 text-emerald-600'
                  : 'bg-slate-100 text-slate-500'
              }`}
            >

              <span
                className={`h-2 w-2 rounded-full ${
                  connection
                    ? 'bg-emerald-500'
                    : 'bg-slate-400'
                }`}
              />

              {transcriptReady ? 'Transcript Ready' : isFinalizing ? 'Finalizing' : connection ? 'Connected' : hasDraft ? 'Transcript incomplete' : isActive ? 'Disconnected' : 'Not recording'}

            </div>

          </div>

          {/* TRANSCRIPT CONTENT */}

          <div className="h-[560px] overflow-y-auto px-6 py-6">

            {transcript.length === 0 ? (

              <div className="flex h-full flex-col items-center justify-center text-center">

                <div className="rounded-2xl bg-indigo-50 p-5">

                  {status === 'recording' ? (
                    <AudioLines
                      size={35}
                      className="animate-pulse text-indigo-500"
                    />
                  ) : (
                    <MicOff
                      size={35}
                      className="text-indigo-400"
                    />
                  )}

                </div>

                <h3 className="mt-5 text-lg font-bold text-[#15182D]">

                  {isFinalizing
                    ? 'Finalizing your transcript...'
                    : status === 'paused'
                      ? 'Recording paused'
                      : isActive
                        ? connection
                          ? 'Listening to your meeting...'
                          : 'Recording audio locally'
                        : status === 'completed'
                          ? 'Recording completed'
                          : 'Ready when you are'}

                </h3>

                <p className="mt-2 max-w-sm text-sm leading-6 text-slate-500">

                  {isActive && !connection
                    ? 'Live transcription requires a connection to the transcription server.'
                    : status === 'completed' && !isFinalizing
                      ? 'No transcript was received. Your recorded audio is available to download.'
                      : 'Your conversation will appear here as it is transcribed.'}

                </p>

              </div>

            ) : (

              <div className="space-y-5">

                {transcript.map(segment => (

                  <div
                    key={segment.id}
                    className="border-b border-slate-100 pb-3"
                  >

                    <div className="flex items-center justify-between gap-3">

                      <span className="text-xs font-bold text-indigo-600">
                        {segment.speaker || ''}
                      </span>

                      <span className="font-mono text-xs text-slate-400">
                        {formatTime(segment.timestamp)}
                      </span>

                    </div>

                    <p className="mt-3 break-words text-sm leading-7 text-slate-700">
                      {segment.text}
                    </p>

                  </div>

                ))}

                {status === 'recording' && connection && (

                  <div className="flex items-center gap-2 px-2 text-xs text-indigo-500">

                    <span className="h-2 w-2 animate-pulse rounded-full bg-indigo-500" />

                    Listening...

                  </div>

                )}

              </div>

            )}

            <div ref={transcriptEndRef} />

          </div>

          {/* TRANSCRIPT FOOTER */}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 bg-[#FCFCFF] px-6 py-4">

            <p className="text-xs text-slate-400">
              {transcript.length} transcript segments
            </p>

            <button
              type="button"
              onClick={downloadTranscript}
              disabled={transcript.length === 0}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-indigo-600 transition hover:bg-indigo-50 disabled:opacity-40"
            >
              <Download size={16} />
              Export Transcript
            </button>

          </div>

        </section>

      </div>

      {/* PAGE FOOTER */}

      <div className="mt-6 flex items-start gap-2 text-xs leading-5 text-slate-400">

        <ShieldCheck
          size={16}
          className="mt-0.5 shrink-0"
        />

        MeetIQ only captures audio after you grant
        permission. Always inform meeting participants
        before recording.

      </div>

    </main>
  )
}
