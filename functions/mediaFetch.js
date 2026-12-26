/**
 * SSRF-safe media fetcher for Cloud Functions multimodal Gemini pipelines.
 * Restricts remote fetches to HTTPS Firebase/GCS Storage hosts with MIME allowlists and byte caps.
 */

export const DEFAULT_ALLOWED_MEDIA_HOSTS = Object.freeze([
  'firebasestorage.googleapis.com',
  'storage.googleapis.com',
])

export const DEFAULT_MAX_MEDIA_BYTES = 10 * 1024 * 1024 // 10 MB

export const GEMINI_API_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent'

/**
 * Checks whether a URL is a valid HTTPS URL targeting an allowed Storage host.
 */
export function isAllowedMediaUrl(rawUrl, allowedHosts = DEFAULT_ALLOWED_MEDIA_HOSTS) {
  if (!rawUrl || typeof rawUrl !== 'string') return false
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    const list = Array.isArray(allowedHosts) ? allowedHosts : DEFAULT_ALLOWED_MEDIA_HOSTS
    return list.some((allowed) => {
      const normalized = String(allowed || '').toLowerCase().trim()
      return normalized && (host === normalized || host.endsWith(`.${normalized}`))
    })
  } catch {
    return false
  }
}

/**
 * Normalizes and validates MIME type against an expected prefix (e.g. 'image/' or 'audio/').
 */
export function isAllowedMimeType(mimeType, expectedPrefix) {
  const clean = String(mimeType || '').split(';')[0].trim().toLowerCase()
  return Boolean(clean && clean.startsWith(expectedPrefix))
}

/**
 * Fetches a media URL safely and returns `{ mimeType, data }` ready for Gemini `inlineData`.
 * Throws an error with `.code` if SSRF, MIME, HTTP, or byte-limit validation fails.
 */
export async function fetchMediaAsInlineData(
  mediaUrl,
  {
    expectedMimePrefix,
    fallbackMimeType,
    maxBytes = DEFAULT_MAX_MEDIA_BYTES,
    allowedHosts = DEFAULT_ALLOWED_MEDIA_HOSTS,
    fetchFn = typeof fetch === 'function' ? fetch : null,
  } = {}
) {
  if (!isAllowedMediaUrl(mediaUrl, allowedHosts)) {
    const err = new Error(`Blocked untrusted media URL host for multimodal fetch: ${mediaUrl}`)
    err.code = 'MEDIA_URL_NOT_ALLOWED'
    throw err
  }
  if (!fetchFn) {
    const err = new Error('Fetch API is unavailable.')
    err.code = 'FETCH_UNAVAILABLE'
    throw err
  }

  const response = await fetchFn(mediaUrl, { method: 'GET', redirect: 'error' })
  if (!response?.ok) {
    const err = new Error(`Media fetch failed with status ${response?.status ?? 'unknown'}`)
    err.code = 'MEDIA_FETCH_FAILED'
    throw err
  }

  const headerLength = Number(response.headers?.get?.('content-length'))
  if (Number.isFinite(headerLength) && headerLength > maxBytes) {
    const err = new Error(`Media exceeds max allowed size (${headerLength} > ${maxBytes} bytes).`)
    err.code = 'MEDIA_TOO_LARGE'
    throw err
  }

  const headerMime = response.headers?.get?.('content-type') || fallbackMimeType || ''
  const mimeType = String(headerMime).split(';')[0].trim().toLowerCase()
  if (expectedMimePrefix && !isAllowedMimeType(mimeType, expectedMimePrefix)) {
    const err = new Error(`Disallowed media MIME type: ${mimeType || 'unknown'}`)
    err.code = 'MEDIA_MIME_DISALLOWED'
    throw err
  }

  const arrayBuffer = await response.arrayBuffer()
  const byteLength = arrayBuffer?.byteLength || 0
  if (byteLength === 0 || byteLength > maxBytes) {
    const err = new Error(`Media payload byte length out of bounds (${byteLength} bytes).`)
    err.code = 'MEDIA_TOO_LARGE'
    throw err
  }

  const data = Buffer.from(arrayBuffer).toString('base64')
  return { mimeType, data }
}
