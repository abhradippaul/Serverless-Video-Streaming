import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react'
import {
  buildHlsStreamUrl,
  deleteVideo,
  fetchVideoById,
  fetchVideos,
  requestPresignedUploadUrl,
  updateVideoStatus,
  uploadFileToS3,
  type PresignedUploadResponse,
  type VideoProcessingStatus,
  type VideoRecord,
} from './api/videoUpload'
import './App.css'

const HlsPlayer = lazy(() =>
  import('./components/HlsPlayer').then((m) => ({ default: m.HlsPlayer })),
)

type UploadStatus = 'idle' | 'requesting' | 'uploading' | 'success' | 'error'

const STATUS_LABELS: Record<VideoProcessingStatus, string> = {
  PENDING_UPLOAD: 'Pending Upload',
  UPLOADED: 'Uploaded • Queued',
  PROCESSING: 'Processing ABR...',
  COMPLETED: 'Completed',
  FAILED: 'Failed',
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const value = bytes / 1024 ** idx
  return `${value.toFixed(idx === 0 ? 0 : 2)} ${units[idx]}`
}

function formatDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function App() {
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [status, setStatus] = useState<UploadStatus>('idle')
  const [progress, setProgress] = useState<number>(0)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [uploadResult, setUploadResult] = useState<PresignedUploadResponse | null>(null)
  const [processingStatus, setProcessingStatus] =
    useState<VideoProcessingStatus | null>(null)
  const [trackingVideoId, setTrackingVideoId] = useState<string | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [hlsInputUrl, setHlsInputUrl] = useState('')
  const [activeStreamUrl, setActiveStreamUrl] = useState<string | null>(null)

  const [videos, setVideos] = useState<VideoRecord[]>([])
  const [isLoadingVideos, setIsLoadingVideos] = useState(false)
  const [videosError, setVideosError] = useState<string | null>(null)
  const [deletingVideoId, setDeletingVideoId] = useState<string | null>(null)

  const fileInputRef = useRef<HTMLInputElement>(null)

  const loadVideos = useCallback(async () => {
    setIsLoadingVideos(true)
    setVideosError(null)
    try {
      const list = await fetchVideos()
      setVideos(list)
    } catch (err) {
      setVideosError(err instanceof Error ? err.message : 'Failed to load videos')
    } finally {
      setIsLoadingVideos(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    fetchVideos()
      .then((list) => {
        if (!cancelled) {
          setVideos(list)
          setVideosError(null)
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setVideosError(
            err instanceof Error ? err.message : 'Failed to load videos',
          )
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  const previewUrl = useMemo(
    () => (selectedFile ? URL.createObjectURL(selectedFile) : null),
    [selectedFile],
  )

  useEffect(() => {
    if (!previewUrl) return
    return () => {
      URL.revokeObjectURL(previewUrl)
    }
  }, [previewUrl])

  const handleFileSelection = (file: File | undefined) => {
    if (!file) return
    if (!file.type.startsWith('video/')) {
      setErrorMessage('Please select a valid video file (MP4, WebM, MOV, etc.).')
      setStatus('error')
      return
    }
    setSelectedFile(file)
    setStatus('idle')
    setProgress(0)
    setErrorMessage(null)
    setUploadResult(null)
    setProcessingStatus(null)
  }

  const onFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    handleFileSelection(event.target.files?.[0])
  }

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setIsDragging(true)
  }

  const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setIsDragging(false)
  }

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setIsDragging(false)
    handleFileSelection(event.dataTransfer.files?.[0])
  }

  const handleUpload = async () => {
    if (!selectedFile) return
    let presigned: PresignedUploadResponse | null = null
    try {
      setStatus('requesting')
      setProgress(0)
      setErrorMessage(null)
      setProcessingStatus('PENDING_UPLOAD')

      presigned = await requestPresignedUploadUrl(selectedFile)

      setStatus('uploading')
      await uploadFileToS3(presigned.uploadUrl, selectedFile, setProgress)

      await updateVideoStatus(presigned.videoId, 'UPLOADED').catch(() => null)

      setUploadResult(presigned)
      setProcessingStatus('UPLOADED')
      setStatus('success')
      setTrackingVideoId(presigned.videoId)

      const fallbackHls = buildHlsStreamUrl(presigned.videoId, presigned.uploadUrl)
      if (fallbackHls) {
        setHlsInputUrl(fallbackHls)
      }

      void loadVideos()
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unexpected upload error'
      if (presigned?.videoId) {
        await updateVideoStatus(presigned.videoId, 'FAILED', msg).catch(() => null)
        setProcessingStatus('FAILED')
        void loadVideos()
      }
      setStatus('error')
      setErrorMessage(msg)
    }
  }

  useEffect(() => {
    if (!trackingVideoId) return

    let cancelled = false
    const pollStatus = async () => {
      try {
        const video = await fetchVideoById(trackingVideoId)
        if (cancelled) return

        setProcessingStatus(video.status)
        setVideos((prev) => {
          const exists = prev.some((v) => v.video_id === video.video_id)
          if (!exists) return [video, ...prev]
          return prev.map((v) => (v.video_id === video.video_id ? video : v))
        })

        if (video.status === 'COMPLETED') {
          const streamUrl =
            video.hls_url || buildHlsStreamUrl(video.video_id) || ''
          if (streamUrl) {
            setHlsInputUrl(streamUrl)
            setActiveStreamUrl(streamUrl)
          }
          setTrackingVideoId(null)
        } else if (video.status === 'FAILED') {
          setErrorMessage(
            video.error_message || 'Video processing failed in Lambda.',
          )
          setTrackingVideoId(null)
        }
      } catch {
        // Keep polling on transient network errors
      }
    }

    void pollStatus()
    const timer = window.setInterval(() => {
      void pollStatus()
    }, 3000)

    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [trackingVideoId])

  const handleLoadStream = () => {
    const trimmed = hlsInputUrl.trim()
    if (!trimmed) return
    setActiveStreamUrl(trimmed)
  }

  const handlePlayVideoRecord = (video: VideoRecord) => {
    const streamUrl = video.hls_url || buildHlsStreamUrl(video.video_id)
    if (!streamUrl) return
    setHlsInputUrl(streamUrl)
    setActiveStreamUrl(streamUrl)
  }

  const handleDeleteVideoRecord = async (video: VideoRecord) => {
    setDeletingVideoId(video.video_id)
    setVideosError(null)
    try {
      await deleteVideo(video.video_id)
      setVideos((prev) => prev.filter((v) => v.video_id !== video.video_id))
      if (trackingVideoId === video.video_id) {
        setTrackingVideoId(null)
      }
      if (activeStreamUrl?.includes(video.video_id)) {
        setActiveStreamUrl(null)
      }
      if (hlsInputUrl.includes(video.video_id)) {
        setHlsInputUrl('')
      }
    } catch (err) {
      setVideosError(
        err instanceof Error ? err.message : 'Failed to delete video',
      )
    } finally {
      setDeletingVideoId(null)
    }
  }

  const handleReset = () => {
    setSelectedFile(null)
    setStatus('idle')
    setProgress(0)
    setErrorMessage(null)
    setUploadResult(null)
    setProcessingStatus(null)
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  const isBusy = status === 'requesting' || status === 'uploading'
  const isPolling = Boolean(trackingVideoId)

  return (
    <main className="upload-page">
      <section className="upload-card">
        <header className="upload-header">
          <h1>Serverless Video Upload</h1>
          <p>Select a video file to upload directly to Amazon S3 via a presigned URL.</p>
        </header>

        <div
          className={`dropzone ${isDragging ? 'dropzone--active' : ''}`}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          onClick={() => !isBusy && fileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if ((e.key === 'Enter' || e.key === ' ') && !isBusy) {
              fileInputRef.current?.click()
            }
          }}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="video/*"
            onChange={onFileInputChange}
            disabled={isBusy}
            hidden
          />
          <p className="dropzone-title">
            {selectedFile ? selectedFile.name : 'Drag & drop a video here, or click to browse'}
          </p>
          <p className="dropzone-subtitle">
            {selectedFile
              ? `${formatBytes(selectedFile.size)} • ${selectedFile.type || 'video/*'}`
              : 'Supports MP4, WebM, MOV, and other browser-compatible video formats'}
          </p>
        </div>

        {previewUrl && (
          <div className="preview-container">
            <video className="video-preview" src={previewUrl} controls />
          </div>
        )}

        {(status === 'uploading' || status === 'success') && (
          <div className="progress-section" aria-live="polite">
            <div className="progress-bar-track">
              <div className="progress-bar-fill" style={{ width: `${progress}%` }} />
            </div>
            <span className="progress-label">{progress}%</span>
          </div>
        )}

        {errorMessage && (
          <div className="status-banner status-banner--error" role="alert">
            {errorMessage}
          </div>
        )}

        {status === 'success' && uploadResult && (
          <div className="status-banner status-banner--success" role="status">
            <div className="status-banner-top">
              <strong>Upload complete!</strong>
              {processingStatus && (
                <span className={`proc-badge proc-badge--${processingStatus.toLowerCase()}`}>
                  {STATUS_LABELS[processingStatus]}
                </span>
              )}
            </div>
            <div>Video ID: <code>{uploadResult.videoId}</code></div>
            <div>S3 Key: <code>{uploadResult.key}</code></div>
          </div>
        )}

        <div className="actions">
          <button
            type="button"
            className="btn btn--primary"
            onClick={handleUpload}
            disabled={!selectedFile || isBusy || status === 'success'}
          >
            {status === 'requesting'
              ? 'Preparing upload...'
              : status === 'uploading'
                ? `Uploading (${progress}%)...`
                : 'Upload to S3'}
          </button>

          {selectedFile && (
            <button
              type="button"
              className="btn btn--secondary"
              onClick={handleReset}
              disabled={isBusy}
            >
              Clear
            </button>
          )}
        </div>

        <hr className="section-divider" />

        <section className="hls-section">
          <div className="hls-section-header">
            <h2>HLS Adaptive Streaming</h2>
            <p>
              {isPolling
                ? `Tracking DynamoDB processing status (${processingStatus ? STATUS_LABELS[processingStatus] : 'Checking...'})...`
                : 'Play an adaptive bitrate HLS master.m3u8 stream from S3.'}
            </p>
          </div>

          <div className="hls-input-row">
            <input
              type="url"
              className="hls-input"
              placeholder="https://<bucket>.s3.<region>.amazonaws.com/hls/<videoId>/master.m3u8"
              value={hlsInputUrl}
              onChange={(e) => setHlsInputUrl(e.target.value)}
            />
            <button
              type="button"
              className="btn btn--primary"
              onClick={handleLoadStream}
              disabled={!hlsInputUrl.trim()}
            >
              Play HLS
            </button>
          </div>

          {activeStreamUrl && (
            <Suspense
              fallback={
                <div className="hls-loading-fallback">Loading ABR video player...</div>
              }
            >
              <HlsPlayer src={activeStreamUrl} />
            </Suspense>
          )}
        </section>

        <hr className="section-divider" />

        <section className="video-library-section">
          <div className="video-library-header">
            <div>
              <h2>Video Library</h2>
              <p>Videos and processing status stored in DynamoDB.</p>
            </div>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => void loadVideos()}
              disabled={isLoadingVideos}
            >
              {isLoadingVideos ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>

          {videosError && (
            <div className="status-banner status-banner--error" role="alert">
              {videosError}
            </div>
          )}

          {!videosError && videos.length === 0 && !isLoadingVideos && (
            <p className="video-library-empty">
              No videos found in DynamoDB yet. Upload a video above to get started.
            </p>
          )}

          {videos.length > 0 && (
            <ul className="video-list">
              {videos.map((video) => {
                const isPlayable = video.status === 'COMPLETED' && Boolean(video.hls_url || video.video_id)
                const isInProgress =
                  video.status === 'UPLOADED' || video.status === 'PROCESSING'
                return (
                  <li key={video.video_id} className="video-list-item">
                    <div className="video-list-meta">
                      <div className="video-list-title-row">
                        <span className="video-list-name">{video.file_name}</span>
                        <span
                          className={`proc-badge proc-badge--${video.status.toLowerCase()}`}
                        >
                          {STATUS_LABELS[video.status]}
                        </span>
                      </div>
                      <div className="video-list-sub">
                        <code>{video.video_id}</code>
                        {video.file_size !== null && (
                          <span>• {formatBytes(video.file_size)}</span>
                        )}
                        <span>• {formatDate(video.created_at)}</span>
                        {video.renditions?.length > 0 && (
                          <span>• {video.renditions.join(', ')}</span>
                        )}
                      </div>
                      {video.status === 'FAILED' && video.error_message && (
                        <div className="video-list-error">{video.error_message}</div>
                      )}
                    </div>

                    <div className="video-list-actions">
                      {isPlayable && (
                        <button
                          type="button"
                          className="btn btn--primary btn--sm"
                          onClick={() => handlePlayVideoRecord(video)}
                          disabled={deletingVideoId === video.video_id}
                        >
                          Play
                        </button>
                      )}
                      {isInProgress && (
                        <button
                          type="button"
                          className="btn btn--secondary btn--sm"
                          onClick={() => setTrackingVideoId(video.video_id)}
                          disabled={
                            trackingVideoId === video.video_id ||
                            deletingVideoId === video.video_id
                          }
                        >
                          {trackingVideoId === video.video_id ? 'Tracking...' : 'Track'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn--danger btn--sm"
                        onClick={() => void handleDeleteVideoRecord(video)}
                        disabled={deletingVideoId === video.video_id}
                      >
                        {deletingVideoId === video.video_id ? 'Deleting...' : 'Delete'}
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      </section>
    </main>
  )
}

export default App
