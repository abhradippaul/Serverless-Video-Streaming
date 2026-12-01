import { useEffect, useRef, useState } from 'react'
import Hls from 'hls.js'

interface QualityLevel {
  index: number
  height: number
  bitrate: number
}

interface HlsPlayerProps {
  src: string
}

export function HlsPlayer({ src }: HlsPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const hlsRef = useRef<Hls | null>(null)

  const [levels, setLevels] = useState<QualityLevel[]>([])
  const [selectedLevel, setSelectedLevel] = useState<number>(-1)
  const [activeLevel, setActiveLevel] = useState<number>(-1)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)

  useEffect(() => {
    const video = videoRef.current
    if (!video || !src) return

    setStatus('loading')
    setErrorMessage(null)
    setLevels([])
    setSelectedLevel(-1)
    setActiveLevel(-1)

    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
      })
      hlsRef.current = hls

      hls.loadSource(src)
      hls.attachMedia(video)

      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        const parsedLevels = data.levels.map((lvl, index) => ({
          index,
          height: lvl.height,
          bitrate: lvl.bitrate,
        }))
        setLevels(parsedLevels)
        setStatus('ready')
      })

      hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
        setActiveLevel(data.level)
      })

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return

        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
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

      return () => {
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
        video.removeEventListener('loadedmetadata', onLoaded)
        video.removeEventListener('error', onErr)
      }
    }

    setStatus('error')
    setErrorMessage('HLS playback is not supported in this browser.')
  }, [src, reloadToken])

  const handleQualityChange = (levelIndex: number) => {
    setSelectedLevel(levelIndex)
    if (hlsRef.current) {
      hlsRef.current.currentLevel = levelIndex
    }
  }

  const activeHeight =
    activeLevel >= 0
      ? levels.find((l) => l.index === activeLevel)?.height
      : undefined

  return (
    <div className="hls-player">
      <div className="preview-container">
        <video
          ref={videoRef}
          className="video-preview"
          controls
          playsInline
        />
      </div>

      <div className="hls-controls">
        <div className="hls-status">
          {status === 'loading' && <span>Loading HLS manifest...</span>}
          {status === 'ready' && (
            <span>
              ABR Ready
              {activeHeight ? ` • Playing ${activeHeight}p` : ''}
            </span>
          )}
          {status === 'error' && <span className="hls-error-text">Stream unavailable</span>}
        </div>

        <div className="hls-actions">
          {levels.length > 0 && (
            <label className="quality-picker">
              <span>Quality:</span>
              <select
                value={selectedLevel}
                onChange={(e) => handleQualityChange(Number(e.target.value))}
              >
                <option value={-1}>
                  Auto{activeHeight ? ` (${activeHeight}p)` : ''}
                </option>
                {levels.map((lvl) => (
                  <option key={lvl.index} value={lvl.index}>
                    {lvl.height ? `${lvl.height}p` : `Level ${lvl.index + 1}`} (
                    {Math.round(lvl.bitrate / 1000)} kbps)
                  </option>
                ))}
              </select>
            </label>
          )}

          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={() => setReloadToken((n) => n + 1)}
          >
            Reload
          </button>
        </div>
      </div>

      {errorMessage && (
        <div className="status-banner status-banner--error" role="alert">
          {errorMessage}
        </div>
      )}
    </div>
  )
}
