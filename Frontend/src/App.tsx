import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react'
import {
  buildHlsStreamUrl,
  checkHlsStreamReady,
  requestPresignedUploadUrl,
  uploadFileToS3,
  type PresignedUploadResponse,
} from './api/videoUpload'
import { HlsPlayer } from './components/HlsPlayer'
import './App.css'

type UploadStatus = 'idle' | 'requesting' | 'uploading' | 'success' | 'error'

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const value = bytes / 1024 ** idx
  return `${value.toFixed(idx === 0 ? 0 : 2)} ${units[idx]}`
}

function App() {
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [status, setStatus] = useState<UploadStatus>('idle')
  const [progress, setProgress] = useState<number>(0)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [uploadResult, setUploadResult] = useState<PresignedUploadResponse | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [hlsInputUrl, setHlsInputUrl] = useState('')
  const [activeStreamUrl, setActiveStreamUrl] = useState<string | null>(null)
  const [isPollingHls, setIsPollingHls] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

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
    try {
      setStatus('requesting')
      setProgress(0)
      setErrorMessage(null)

      const presigned = await requestPresignedUploadUrl(selectedFile)

      setStatus('uploading')
      await uploadFileToS3(presigned.uploadUrl, selectedFile, setProgress)

      setUploadResult(presigned)
      setStatus('success')

      const hlsUrl = buildHlsStreamUrl(presigned.videoId, presigned.uploadUrl)
      if (hlsUrl) {
        setHlsInputUrl(hlsUrl)
        setIsPollingHls(true)
      }
    } catch (err) {
      setStatus('error')
      setErrorMessage(err instanceof Error ? err.message : 'Unexpected upload error')
    }
  }

  useEffect(() => {
    if (!isPollingHls || !hlsInputUrl) return

    let cancelled = false
    const poll = async () => {
      const ready = await checkHlsStreamReady(hlsInputUrl)
      if (!cancelled && ready) {
        setActiveStreamUrl(hlsInputUrl)
        setIsPollingHls(false)
      }
    }

    void poll()
    const timer = window.setInterval(() => {
      void poll()
    }, 4000)

    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [isPollingHls, hlsInputUrl])

  const handleLoadStream = () => {
    const trimmed = hlsInputUrl.trim()
    if (!trimmed) return
    setIsPollingHls(false)
    setActiveStreamUrl(trimmed)
  }

  const handleReset = () => {
    setSelectedFile(null)
    setStatus('idle')
    setProgress(0)
    setErrorMessage(null)
    setUploadResult(null)
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  const isBusy = status === 'requesting' || status === 'uploading'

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
            <strong>Upload complete!</strong>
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
              {isPollingHls
                ? 'Waiting for Lambda ABR transcoding to finish (checking every 4s)...'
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

          {activeStreamUrl && <HlsPlayer src={activeStreamUrl} />}
        </section>
      </section>
    </main>
  )
}

export default App
