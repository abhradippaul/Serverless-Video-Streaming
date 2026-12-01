import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react'
import {
  requestPresignedUploadUrl,
  uploadFileToS3,
  type PresignedUploadResponse,
} from './api/videoUpload'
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
    } catch (err) {
      setStatus('error')
      setErrorMessage(err instanceof Error ? err.message : 'Unexpected upload error')
    }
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
      </section>
    </main>
  )
}

export default App
