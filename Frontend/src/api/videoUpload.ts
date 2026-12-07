export type VideoProcessingStatus =
  | 'PENDING_UPLOAD'
  | 'UPLOADED'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'FAILED'

export interface PresignedUploadResponse {
  videoId: string
  key: string
  uploadUrl: string
  expiresIn: number
  status?: VideoProcessingStatus
}

export interface VideoRecord {
  user_id: string
  job_id: string
  video_id: string
  file_name: string
  content_type: string
  file_size: number | null
  raw_key: string
  bucket: string
  hls_key: string | null
  hls_url: string | null
  status: VideoProcessingStatus
  renditions: string[]
  error_message: string | null
  created_at: string
  updated_at: string
}

const rawBaseUrl = import.meta.env.VITE_API_BASE_URL || 'http://localhost:3000'
const API_BASE_URL = rawBaseUrl.replace(/\/+$/, '')
const HLS_BASE_URL = (import.meta.env.VITE_HLS_BASE_URL || '').replace(/\/+$/, '')

export function buildHlsStreamUrl(
  videoId: string,
  uploadUrl?: string,
): string | null {
  const cleanId = videoId.trim()
  if (!cleanId) return null

  if (HLS_BASE_URL) {
    return `${HLS_BASE_URL}/hls/${cleanId}/master.m3u8`
  }

  if (uploadUrl) {
    try {
      const origin = new URL(uploadUrl).origin
      return `${origin}/hls/${cleanId}/master.m3u8`
    } catch {
      return null
    }
  }

  return null
}

export async function checkHlsStreamReady(streamUrl: string): Promise<boolean> {
  try {
    const response = await fetch(streamUrl, { method: 'HEAD' })
    return response.ok
  } catch {
    return false
  }
}

export async function requestPresignedUploadUrl(
  file: File,
): Promise<PresignedUploadResponse> {
  const response = await fetch(`${API_BASE_URL}/api/videos/upload-url`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      fileName: file.name,
      contentType: file.type || 'video/mp4',
      fileSize: file.size,
    }),
  })

  const data = await response.json().catch(() => ({}))

  if (!response.ok) {
    throw new Error(
      typeof data.error === 'string'
        ? data.error
        : `Failed to get upload URL (HTTP ${response.status})`,
    )
  }

  return data as PresignedUploadResponse
}

export async function updateVideoStatus(
  videoId: string,
  status: VideoProcessingStatus,
  errorMessage?: string,
): Promise<VideoRecord> {
  const response = await fetch(
    `${API_BASE_URL}/api/videos/${encodeURIComponent(videoId)}/status`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ status, errorMessage }),
    },
  )

  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(
      typeof data.error === 'string'
        ? data.error
        : `Failed to update video status (HTTP ${response.status})`,
    )
  }

  return data.video as VideoRecord
}

export async function fetchVideos(): Promise<VideoRecord[]> {
  const response = await fetch(`${API_BASE_URL}/api/videos`)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(
      typeof data.error === 'string'
        ? data.error
        : `Failed to fetch videos (HTTP ${response.status})`,
    )
  }
  return Array.isArray(data.videos) ? (data.videos as VideoRecord[]) : []
}

export async function fetchVideoById(videoId: string): Promise<VideoRecord> {
  const response = await fetch(
    `${API_BASE_URL}/api/videos/${encodeURIComponent(videoId)}`,
  )
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(
      typeof data.error === 'string'
        ? data.error
        : `Failed to fetch video (HTTP ${response.status})`,
    )
  }
  return data.video as VideoRecord
}

export async function deleteVideo(videoId: string): Promise<void> {
  const response = await fetch(
    `${API_BASE_URL}/api/videos/${encodeURIComponent(videoId)}`,
    {
      method: 'DELETE',
    },
  )
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(
      typeof data.error === 'string'
        ? data.error
        : `Failed to delete video (HTTP ${response.status})`,
    )
  }
}

export function uploadFileToS3(
  uploadUrl: string,
  file: File,
  onProgress?: (percent: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', uploadUrl, true)
    xhr.setRequestHeader('Content-Type', file.type || 'video/mp4')

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        const percent = Math.round((event.loaded / event.total) * 100)
        onProgress(percent)
      }
    }

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100)
        resolve()
      } else {
        reject(new Error(`S3 upload failed with status ${xhr.status}`))
      }
    }

    xhr.onerror = () => {
      reject(
        new Error(
          'Network error while uploading to S3. Check bucket CORS configuration.',
        ),
      )
    }

    xhr.send(file)
  })
}
