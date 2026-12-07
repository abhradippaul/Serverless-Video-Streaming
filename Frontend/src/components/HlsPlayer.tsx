import { useEffect, useRef, useState } from 'react'
import Hls, { type HlsConfig } from 'hls.js'

interface QualityLevel {
  index: number
  height: number
  width: number
  bitrate: number
  frameRate?: number
}

type AbrProfile = 'balanced' | 'quality' | 'saver'

interface TelemetryState {
  bandwidthBps: number
  bufferAheadSec: number
  droppedFrames: number
  lastFragDurationMs: number | null
  lastFragSizeBytes: number | null
  isBuffering: boolean
}

interface SwitchLogEntry {
  id: number
  time: string
  label: string
}

interface HlsPlayerProps {
  src: string
}

const ABR_PROFILES: Record<
  AbrProfile,
  {
    label: string
    description: string
    config: Partial<HlsConfig>
  }
> = {
  balanced: {
    label: 'Balanced',
    description: 'Fast startup with 15s buffer target and smooth ABR ramp-up',
    config: {
      abrEwmaDefaultEstimate: 600_000,
      abrBandWidthFactor: 0.9,
      abrBandWidthUpFactor: 0.7,
      maxBufferLength: 15,
      maxMaxBufferLength: 30,
    },
  },
  quality: {
    label: 'Quality First',
    description: 'Aggressive ramp-up and larger 30s buffer',
    config: {
      abrEwmaDefaultEstimate: 2_500_000,
      abrBandWidthFactor: 0.95,
      abrBandWidthUpFactor: 0.85,
      maxBufferLength: 30,
      maxMaxBufferLength: 60,
    },
  },
  saver: {
    label: 'Data Saver',
    description: 'Conservative upgrades and smaller 10s buffer',
    config: {
      abrEwmaDefaultEstimate: 400_000,
      abrBandWidthFactor: 0.75,
      abrBandWidthUpFactor: 0.5,
      maxBufferLength: 10,
      maxMaxBufferLength: 20,
    },
  },
}

function formatBitrate(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '—'
  if (bps >= 1_000_000) {
    return `${(bps / 1_000_000).toFixed(2)} Mbps`
  }
  return `${Math.round(bps / 1000)} kbps`
}

function formatBufferAhead(video: HTMLVideoElement): number {
  const { buffered, currentTime } = video
  for (let i = 0; i < buffered.length; i += 1) {
    const start = buffered.start(i)
    const end = buffered.end(i)
    if (currentTime >= start - 0.5 && currentTime <= end) {
      return Math.max(0, end - Math.max(currentTime, start))
    }
  }
  return 0
}

function formatTimeStamp(): string {
  return new Date().toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

export function HlsPlayer({ src }: HlsPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const hlsRef = useRef<Hls | null>(null)
  const switchIdRef = useRef(0)

  const [levels, setLevels] = useState<QualityLevel[]>([])
  const [selectedLevel, setSelectedLevel] = useState<number>(-1)
  const [activeLevel, setActiveLevel] = useState<number>(-1)
  const [switchingToLevel, setSwitchingToLevel] = useState<number | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)

  const [abrProfile, setAbrProfile] = useState<AbrProfile>('balanced')
  const [capToPlayerSize, setCapToPlayerSize] = useState(true)
  const [playbackRate, setPlaybackRate] = useState(1)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [switchLogs, setSwitchLogs] = useState<SwitchLogEntry[]>([])
  const [isPipActive, setIsPipActive] = useState(false)
  const [telemetry, setTelemetry] = useState<TelemetryState>({
    bandwidthBps: 0,
    bufferAheadSec: 0,
    droppedFrames: 0,
    lastFragDurationMs: null,
    lastFragSizeBytes: null,
    isBuffering: false,
  })

  const abrProfileRef = useRef<AbrProfile>(abrProfile)
  const capToPlayerSizeRef = useRef<boolean>(capToPlayerSize)

  const pipSupported =
    typeof document !== 'undefined' && Boolean(document.pictureInPictureEnabled)

  useEffect(() => {
    const video = videoRef.current
    if (!video || !src) return

    setStatus('loading')
    setErrorMessage(null)
    setLevels([])
    setSelectedLevel(-1)
    setActiveLevel(-1)
    setSwitchingToLevel(null)
    setSwitchLogs([])
    setTelemetry({
      bandwidthBps: 0,
      bufferAheadSec: 0,
      droppedFrames: 0,
      lastFragDurationMs: null,
      lastFragSizeBytes: null,
      isBuffering: false,
    })

    const onWaiting = () =>
      setTelemetry((prev) => ({ ...prev, isBuffering: true }))
    const onClearBuffering = () =>
      setTelemetry((prev) => ({ ...prev, isBuffering: false }))
    const onEnterPip = () => setIsPipActive(true)
    const onLeavePip = () => setIsPipActive(false)

    video.addEventListener('waiting', onWaiting)
    video.addEventListener('playing', onClearBuffering)
    video.addEventListener('canplay', onClearBuffering)
    video.addEventListener('pause', onClearBuffering)
    video.addEventListener('ended', onClearBuffering)
    video.addEventListener('enterpictureinpicture', onEnterPip)
    video.addEventListener('leavepictureinpicture', onLeavePip)

    if (Hls.isSupported()) {
      const profileCfg = ABR_PROFILES[abrProfileRef.current].config
      let networkRecoveries = 0
      let mediaRecoveries = 0

      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        startLevel: -1,
        startFragPrefetch: true,
        capLevelToPlayerSize: capToPlayerSizeRef.current,
        capLevelOnFPSDrop: true,
        abrMaxWithRealBitrate: true,
        abrEwmaFastVoD: 2.0,
        abrEwmaSlowVoD: 6.0,
        maxFragLookUpTolerance: 0.25,
        maxBufferHole: 0.5,
        nudgeOffset: 0.2,
        nudgeMaxRetry: 5,
        backBufferLength: 30,
        maxBufferSize: 60 * 1000 * 1000,
        fragLoadingMaxRetry: 4,
        manifestLoadingMaxRetry: 4,
        levelLoadingMaxRetry: 4,
        ...profileCfg,
      })
      hlsRef.current = hls

      hls.loadSource(src)
      hls.attachMedia(video)

      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        const parsedLevels: QualityLevel[] = data.levels.map((lvl, index) => ({
          index,
          height: lvl.height,
          width: lvl.width,
          bitrate: lvl.bitrate,
          frameRate: lvl.frameRate || undefined,
        }))
        setLevels(parsedLevels)
        setStatus('ready')
      })

      hls.on(Hls.Events.LEVEL_SWITCHING, (_event, data) => {
        setSwitchingToLevel(data.level)
      })

      hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
        setActiveLevel(data.level)
        setSwitchingToLevel(null)

        const lvl = hls.levels[data.level]
        const resLabel = lvl?.height ? `${lvl.height}p` : `Level ${data.level + 1}`
        const modeLabel = hls.autoLevelEnabled ? 'Auto' : 'Manual'
        switchIdRef.current += 1
        const entry: SwitchLogEntry = {
          id: switchIdRef.current,
          time: formatTimeStamp(),
          label: `${modeLabel} → ${resLabel} (${formatBitrate(lvl?.bitrate ?? 0)})`,
        }
        setSwitchLogs((prev) => [entry, ...prev].slice(0, 6))
      })

      hls.on(Hls.Events.FRAG_LOADED, (_event, data) => {
        const stats = data.frag.stats
        const durationMs =
          stats.loading.end > stats.loading.start
            ? Math.round(stats.loading.end - stats.loading.start)
            : null
        const sizeBytes = stats.total || stats.loaded || null

        setTelemetry((prev) => ({
          ...prev,
          bandwidthBps: hls.bandwidthEstimate || prev.bandwidthBps,
          lastFragDurationMs: durationMs,
          lastFragSizeBytes: sizeBytes,
        }))
      })

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return

        if (
          data.type === Hls.ErrorTypes.NETWORK_ERROR &&
          networkRecoveries < 2
        ) {
          networkRecoveries += 1
          hls.startLoad()
          return
        }

        if (
          data.type === Hls.ErrorTypes.MEDIA_ERROR &&
          mediaRecoveries < 2
        ) {
          mediaRecoveries += 1
          hls.recoverMediaError()
          return
        }

        const httpCode = data.response?.code
        if (httpCode === 404) {
          setErrorMessage(
            'HLS manifest not found yet (404). Video transcoding may still be in progress.',
          )
        } else if (httpCode === 403) {
          setErrorMessage(
            'Access denied (403) loading HLS stream. Ensure the S3 bucket allows public GET on hls/* or use a CloudFront distribution.',
          )
        } else {
          setErrorMessage(
            `Failed to load HLS stream (${data.details || data.type}).`,
          )
        }
        setStatus('error')
        hls.destroy()
      })

      const telemetryTimer = window.setInterval(() => {
        const quality = video.getVideoPlaybackQuality?.()
        setTelemetry((prev) => ({
          ...prev,
          bandwidthBps: hls.bandwidthEstimate || prev.bandwidthBps,
          bufferAheadSec: formatBufferAhead(video),
          droppedFrames: quality?.droppedVideoFrames ?? prev.droppedFrames,
        }))
      }, 1000)

      return () => {
        window.clearInterval(telemetryTimer)
        video.removeEventListener('waiting', onWaiting)
        video.removeEventListener('playing', onClearBuffering)
        video.removeEventListener('canplay', onClearBuffering)
        video.removeEventListener('pause', onClearBuffering)
        video.removeEventListener('ended', onClearBuffering)
        video.removeEventListener('enterpictureinpicture', onEnterPip)
        video.removeEventListener('leavepictureinpicture', onLeavePip)
        hls.destroy()
        hlsRef.current = null
      }
    }

    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = src
      const onLoaded = () => setStatus('ready')
      const onErr = () => {
        setStatus('error')
        setErrorMessage('Failed to load native HLS stream.')
      }
      video.addEventListener('loadedmetadata', onLoaded)
      video.addEventListener('error', onErr)
      return () => {
        video.removeEventListener('waiting', onWaiting)
        video.removeEventListener('playing', onClearBuffering)
        video.removeEventListener('canplay', onClearBuffering)
        video.removeEventListener('pause', onClearBuffering)
        video.removeEventListener('ended', onClearBuffering)
        video.removeEventListener('enterpictureinpicture', onEnterPip)
        video.removeEventListener('leavepictureinpicture', onLeavePip)
        video.removeEventListener('loadedmetadata', onLoaded)
        video.removeEventListener('error', onErr)
      }
    }

    setStatus('error')
    setErrorMessage('HLS playback is not supported in this browser.')
    return () => {
      video.removeEventListener('waiting', onWaiting)
      video.removeEventListener('playing', onClearBuffering)
      video.removeEventListener('canplay', onClearBuffering)
      video.removeEventListener('pause', onClearBuffering)
      video.removeEventListener('ended', onClearBuffering)
      video.removeEventListener('enterpictureinpicture', onEnterPip)
      video.removeEventListener('leavepictureinpicture', onLeavePip)
    }
  }, [src, reloadToken])

  useEffect(() => {
    abrProfileRef.current = abrProfile
    const hls = hlsRef.current
    if (!hls) return
    Object.assign(hls.config, ABR_PROFILES[abrProfile].config)
  }, [abrProfile])

  useEffect(() => {
    capToPlayerSizeRef.current = capToPlayerSize
    const hls = hlsRef.current
    if (!hls) return
    hls.config.capLevelToPlayerSize = capToPlayerSize
    if (!capToPlayerSize) {
      hls.autoLevelCapping = -1
    }
  }, [capToPlayerSize])

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate
    }
  }, [playbackRate])

  const handleQualityChange = (levelIndex: number) => {
    setSelectedLevel(levelIndex)
    const hls = hlsRef.current
    const video = videoRef.current
    if (!hls) return

    const bufferAhead = video ? formatBufferAhead(video) : 0
    if (bufferAhead > 0.5) {
      // Smooth switch at the next segment boundary without flushing existing buffer
      hls.nextLevel = levelIndex
      setSwitchingToLevel(levelIndex >= 0 ? levelIndex : null)
    } else {
      hls.currentLevel = levelIndex
    }
  }

  const handleTogglePip = async () => {
    const video = videoRef.current
    if (!video || !pipSupported) return
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture()
      } else {
        await video.requestPictureInPicture()
      }
    } catch {
      // Ignore user-gesture or browser PiP rejections
    }
  }

  const activeLvl =
    activeLevel >= 0 ? levels.find((l) => l.index === activeLevel) : undefined
  const switchingLvl =
    switchingToLevel !== null
      ? levels.find((l) => l.index === switchingToLevel)
      : undefined
  const isAuto = selectedLevel === -1

  return (
    <div className="hls-player">
      <div className="preview-container">
        <video
          ref={videoRef}
          className="video-preview"
          controls
          playsInline
          preload="auto"
        />
      </div>

      <div className="hls-controls">
        <div className="hls-status">
          <span
            className={`status-dot status-dot--${
              status === 'error'
                ? 'error'
                : telemetry.isBuffering || status === 'loading'
                  ? 'loading'
                  : 'ready'
            }`}
          />
          {status === 'loading' && <span>Loading HLS manifest...</span>}
          {status === 'ready' && (
            <span>
              <span className="abr-badge">{isAuto ? 'ABR Auto' : 'Manual'}</span>
              {activeLvl
                ? ` ${activeLvl.height ? `${activeLvl.height}p` : `L${activeLvl.index + 1}`} • ${formatBitrate(activeLvl.bitrate)}`
                : ' Ready'}
              {switchingLvl && switchingLvl.index !== activeLevel
                ? ` → ${switchingLvl.height ? `${switchingLvl.height}p` : `L${switchingLvl.index + 1}`}...`
                : ''}
            </span>
          )}
          {status === 'error' && (
            <span className="hls-error-text">Stream unavailable</span>
          )}
        </div>

        <div className="hls-actions">
          {levels.length > 0 && (
            <label className="quality-picker">
              <span>Quality</span>
              <select
                value={selectedLevel}
                onChange={(e) => handleQualityChange(Number(e.target.value))}
              >
                <option value={-1}>
                  Auto
                  {activeLvl?.height ? ` (${activeLvl.height}p)` : ''}
                </option>
                {levels.map((lvl) => (
                  <option key={lvl.index} value={lvl.index}>
                    {lvl.height ? `${lvl.height}p` : `Level ${lvl.index + 1}`} (
                    {formatBitrate(lvl.bitrate)}
                    {lvl.frameRate ? ` • ${Math.round(lvl.frameRate)}fps` : ''})
                  </option>
                ))}
              </select>
            </label>
          )}

          <label className="quality-picker">
            <span>Speed</span>
            <select
              value={playbackRate}
              onChange={(e) => setPlaybackRate(Number(e.target.value))}
            >
              <option value={0.5}>0.5x</option>
              <option value={1}>1x</option>
              <option value={1.25}>1.25x</option>
              <option value={1.5}>1.5x</option>
              <option value={2}>2x</option>
            </select>
          </label>

          {pipSupported && (
            <button
              type="button"
              className={`btn btn--secondary btn--sm ${isPipActive ? 'btn--active' : ''}`}
              onClick={() => void handleTogglePip()}
              title="Picture in Picture"
            >
              PiP
            </button>
          )}

          <button
            type="button"
            className={`btn btn--secondary btn--sm ${showAdvanced ? 'btn--active' : ''}`}
            onClick={() => setShowAdvanced((v) => !v)}
          >
            ABR Stats
          </button>

          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={() => setReloadToken((n) => n + 1)}
          >
            Reload
          </button>
        </div>
      </div>

      {status === 'ready' && (
        <div className="abr-telemetry-strip">
          <div className="abr-metric">
            <span className="abr-metric-label">Bandwidth</span>
            <span className="abr-metric-value">
              {formatBitrate(telemetry.bandwidthBps)}
            </span>
          </div>
          <div className="abr-metric">
            <span className="abr-metric-label">Buffer</span>
            <span className="abr-metric-value">
              {telemetry.bufferAheadSec.toFixed(1)}s
            </span>
          </div>
          <div className="abr-metric">
            <span className="abr-metric-label">Dropped</span>
            <span className="abr-metric-value">{telemetry.droppedFrames}</span>
          </div>
          <div className="abr-metric">
            <span className="abr-metric-label">Last Segment</span>
            <span className="abr-metric-value">
              {telemetry.lastFragDurationMs !== null
                ? `${telemetry.lastFragDurationMs}ms${
                    telemetry.lastFragSizeBytes
                      ? ` (${Math.round(telemetry.lastFragSizeBytes / 1024)} KB)`
                      : ''
                  }`
                : '—'}
            </span>
          </div>
        </div>
      )}

      {showAdvanced && (
        <div className="abr-advanced-panel">
          <div className="abr-advanced-row">
            <label className="quality-picker">
              <span>ABR Profile</span>
              <select
                value={abrProfile}
                onChange={(e) => setAbrProfile(e.target.value as AbrProfile)}
              >
                {Object.entries(ABR_PROFILES).map(([key, item]) => (
                  <option key={key} value={key}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="abr-checkbox">
              <input
                type="checkbox"
                checked={capToPlayerSize}
                onChange={(e) => setCapToPlayerSize(e.target.checked)}
              />
              <span>Cap resolution to player size</span>
            </label>
          </div>

          <p className="abr-profile-hint">
            {ABR_PROFILES[abrProfile].description}
          </p>

          {switchLogs.length > 0 && (
            <div className="abr-switch-log">
              <div className="abr-switch-log-title">Recent Quality Switches</div>
              <ul>
                {switchLogs.map((entry) => (
                  <li key={entry.id}>
                    <code>{entry.time}</code>
                    <span>{entry.label}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {errorMessage && (
        <div className="status-banner status-banner--error" role="alert">
          {errorMessage}
        </div>
      )}
    </div>
  )
}
