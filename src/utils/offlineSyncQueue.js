import { compressImageForOffline } from './idbOfflineDrafts'
import { findWardForCoordinates } from './geo'
import { generateIdempotencyKey } from './offlineConcurrency'
import { generateLocalReceiptId } from './offlineReceipt'

export { generateLocalReceiptId }

const DB_NAME = 'civic-connect-offline-sync'
const DB_VERSION = 1
const STORE_NAME = 'queued-reports'

export const OFFLINE_SYNC_TAG = 'civic-connect-offline-complaints'
export const QUEUE_CHANGE_EVENT = 'civic-offline-queue-changed'

export const SYNC_STATES = Object.freeze({
  QUEUED: 'queued',
  SYNCING: 'syncing',
  FAILED: 'failed',
  CONFLICT: 'conflict',
  DEAD_LETTER: 'dead_letter',
})

export const MAX_SYNC_RETRIES = 5
export const MAX_QUEUE_ITEMS = 50
export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024 // 15 MiB per attachment bundle
export const DEFAULT_DEAD_LETTER_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 7 days
export const MIN_FREE_QUOTA_BYTES = 2 * 1024 * 1024 // 2 MiB headroom

export function estimateBlobSize(blob) {
  if (!blob) return 0
  if (typeof blob.size === 'number' && Number.isFinite(blob.size)) return blob.size
  if (typeof blob.byteLength === 'number' && Number.isFinite(blob.byteLength)) return blob.byteLength
  return 0
}

/**
 * Checks whether browser storage quota can accommodate `incomingBytes` with safety headroom.
 */
export async function checkOfflineStorageQuota(
  incomingBytes = 0,
  {
    maxAttachmentBytes = MAX_ATTACHMENT_BYTES,
    minFreeBytes = MIN_FREE_QUOTA_BYTES,
    estimateFn = typeof navigator !== 'undefined' && navigator.storage?.estimate
      ? () => navigator.storage.estimate()
      : null,
  } = {}
) {
  if (incomingBytes > maxAttachmentBytes) {
    const error = new Error(
      `Offline attachment bundle (${incomingBytes} bytes) exceeds max allowed size (${maxAttachmentBytes} bytes).`
    )
    error.code = 'OFFLINE_ATTACHMENT_TOO_LARGE'
    throw error
  }

  if (!estimateFn) {
    return { allowed: true, availableBytes: null }
  }

  try {
    const { quota, usage } = (await estimateFn()) || {}
    if (typeof quota === 'number' && typeof usage === 'number' && quota > 0) {
      const availableBytes = Math.max(0, quota - usage)
      if (availableBytes < incomingBytes + minFreeBytes) {
        const error = new Error(
          `Insufficient offline storage quota (${availableBytes} bytes free, need ${incomingBytes + minFreeBytes} bytes).`
        )
        error.code = 'OFFLINE_QUOTA_EXCEEDED'
        error.availableBytes = availableBytes
        throw error
      }
      return { allowed: true, availableBytes }
    }
  } catch (err) {
    if (err?.code === 'OFFLINE_QUOTA_EXCEEDED') throw err
    // Ignore unsupported/failing quota estimate APIs
  }
  return { allowed: true, availableBytes: null }
}

/**
 * Determines the next sync state after a failed upload attempt.
 */
export function classifySyncFailure(retryCount = 0, maxRetries = MAX_SYNC_RETRIES) {
  const safeRetries = Math.max(0, Number(retryCount) || 0)
  return safeRetries >= maxRetries ? SYNC_STATES.DEAD_LETTER : SYNC_STATES.FAILED
}

/**
 * Splits queued records into retained vs. evictable stale dead-letter entries.
 */
export function partitionStaleDeadLetters(
  records = [],
  { maxAgeMs = DEFAULT_DEAD_LETTER_TTL_MS, nowMs = Date.now() } = {}
) {
  const retained = []
  const evicted = []
  for (const record of Array.isArray(records) ? records : []) {
    const ts = new Date(record?.updatedAt || record?.createdAt || 0).getTime()
    const isExpiredDeadLetter =
      record?.syncState === SYNC_STATES.DEAD_LETTER &&
      Number.isFinite(ts) &&
      ts > 0 &&
      nowMs - ts >= maxAgeMs
    if (isExpiredDeadLetter) {
      evicted.push(record)
    } else {
      retained.push(record)
    }
  }
  return { retained, evicted }
}

export const STALE_SYNC_TIMEOUT_MS = 120000

/**
 * Exponential backoff delay in milliseconds (capped at 5 minutes).
 */
export function calculateBackoffMs(retryCount = 0, baseMs = 2000, maxMs = 300000) {
  const safeRetries = Math.max(0, Number(retryCount) || 0)
  return Math.min(maxMs, baseMs * Math.pow(2, safeRetries))
}

function notifyQueueChanged() {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(QUEUE_CHANGE_EVENT))
  }
}

export async function registerBackgroundSync(tag = OFFLINE_SYNC_TAG) {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false
  try {
    const registration = await navigator.serviceWorker.ready
    if (registration && 'sync' in registration) {
      await registration.sync.register(tag)
      return true
    }
  } catch {
    // Background Sync API may be unsupported or blocked; online listener remains active
  }
  return false
}

function openSyncDatabase() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not supported in this environment'))
      return
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION)

    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'localId' })
        store.createIndex('userId', 'userId', { unique: false })
        store.createIndex('createdAt', 'createdAt', { unique: false })
        store.createIndex('syncState', 'syncState', { unique: false })
      }
    }

    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function sortFifo(records = []) {
  return [...records].sort((a, b) => {
    const tA = new Date(a.createdAt || 0).getTime()
    const tB = new Date(b.createdAt || 0).getTime()
    return tA - tB
  })
}

/**
 * Enqueues an offline complaint draft along with its binary photo Blob and voice recording Blob.
 */
export async function enqueueOfflineSubmission(payload) {
  const photoFile = payload.photoFile ? await compressImageForOffline(payload.photoFile) : null
  return persistSubmission({ ...payload, photoFile })
}

export async function persistSubmission(payload) {
  if (!payload.userId) throw new Error('Missing submission owner')
  const photoBlob = payload.photoFile || payload.photoBlob || null
  const audioBlob = payload.audioBlob || payload.audioFile || payload.voiceNote?.blob || null
  await checkOfflineStorageQuota(estimateBlobSize(photoBlob) + estimateBlobSize(audioBlob))

  const photoName = photoBlob?.name || payload.photoName || null
  const photoType = photoBlob?.type || payload.photoType || null

  const audioDuration = payload.audioDuration ?? payload.voiceNote?.durationSeconds ?? null
  const audioMimeType =
    audioBlob?.type || payload.audioMimeType || payload.voiceNote?.contentType || null

  let wardId = payload.wardId || null
  let wardName = payload.wardName || null
  let zoneName = payload.zoneName || null
  let jurisdictionMeta = payload.jurisdictionMeta || null

  if (!wardId && payload.latitude != null && payload.longitude != null) {
    try {
      const ward = findWardForCoordinates({ lat: payload.latitude, lng: payload.longitude })
      if (ward) {
        wardId = ward.wardId
        wardName = ward.wardName
        zoneName = ward.zoneName
        jurisdictionMeta = ward
      }
    } catch {
      // Fallback silently
    }
  }

  const now = new Date()
  const localId =
    payload.localId ||
    (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `local-${Date.now()}-${Math.random().toString(16).slice(2)}`)

  const record = {
    ...payload,
    localId,
    localReceiptId: payload.localReceiptId || generateLocalReceiptId(now),
    photoBlob,
    photoFile: photoBlob,
    photoName,
    photoType,
    audioBlob,
    audioDuration,
    audioMimeType,
    wardId,
    ward: wardId,
    wardName,
    zoneName,
    jurisdictionMeta,
    syncState: payload.syncState || (payload.syncStatus === 'syncing' ? SYNC_STATES.SYNCING : SYNC_STATES.QUEUED),
    idempotencyKey:
      payload.idempotencyKey ||
      generateIdempotencyKey(localId, payload.operationType || 'create'),
    expectedVersion: payload.expectedVersion ?? 1,
    retryCount: payload.retryCount ?? 0,
    nextRetryAt: payload.nextRetryAt ?? 0,
    lastError: payload.lastError ?? null,
    createdAt: payload.createdAt || now.toISOString(),
  }

  const db = await openSyncDatabase()
  const saved = await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    const store = tx.objectStore(STORE_NAME)
    const request = store.get(localId)
    request.onsuccess = () => {
      const existing = request.result
      if (existing) {
        if (existing.userId !== record.userId || existing.idempotencyKey && existing.idempotencyKey !== record.idempotencyKey) {
          reject(new Error('Offline submission ID collision'))
          return
        }
        // A previous migration may have committed before source cleanup failed.
        const photo = existing.photoFile || existing.photoBlob || photoBlob
        const audio = existing.audioBlob || existing.audioFile || existing.voiceNote?.blob || audioBlob
        Object.assign(record, existing, { photoBlob: photo, photoFile: photo, audioBlob: audio })
      }
      try {
        store.put(record)
      } catch (error) {
        reject(error)
      }
    }

    tx.oncomplete = () => {
      db.close()
      resolve(record)
    }
    tx.onabort = tx.onerror = () => {
      db.close()
      reject(tx.error)
    }
  })

  notifyQueueChanged()
  registerBackgroundSync()
  return saved
}

/**
 * Retrieves all queued/syncing/failed submissions for a user in FIFO order.
 */
export async function getQueuedSubmissions(userId = null) {
  const db = await openSyncDatabase()

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const request = tx.objectStore(STORE_NAME).getAll()

    request.onsuccess = () => {
      const all = Array.isArray(request.result) ? request.result : []
      const filtered = userId ? all.filter((item) => item.userId === userId) : all
      resolve(sortFifo(filtered))
      db.close()
    }
    request.onerror = () => {
      db.close()
      reject(request.error)
    }
  })
}

/**
 * Retrieves submissions eligible for immediate synchronization in FIFO order,
 * respecting exponential backoff timestamps for failed items.
 */
export async function getPendingSubmissionsForSync(userId, nowMs = Date.now()) {
  const all = await getQueuedSubmissions(userId)
  return all.filter((item) => {
    if (item.syncState === SYNC_STATES.QUEUED) return true
    if (item.syncState === SYNC_STATES.FAILED) {
      return !item.nextRetryAt || nowMs >= item.nextRetryAt
    }
    if (item.syncState === SYNC_STATES.SYNCING) {
      const attemptMs = item.syncAttemptAt ? new Date(item.syncAttemptAt).getTime() : 0
      return !attemptMs || nowMs - attemptMs > STALE_SYNC_TIMEOUT_MS
    }
    return false
  })
}

/**
 * Updates the syncState (`queued` | `syncing` | `failed`) and retry metadata of a record.
 */
export async function updateSubmissionState(localId, syncState, meta = {}) {
  if (!localId) return false
  const db = await openSyncDatabase()

  const updated = await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    const store = tx.objectStore(STORE_NAME)
    const getReq = store.get(localId)

    getReq.onsuccess = () => {
      const record = getReq.result
      if (!record || (meta.claim && record.syncState === SYNC_STATES.SYNCING && Date.now() - Date.parse(record.syncAttemptAt) <= STALE_SYNC_TIMEOUT_MS)) {
        resolve(false)
        return
      }
      record.syncState = syncState
      if (syncState === SYNC_STATES.SYNCING) {
        record.syncAttemptAt = new Date().toISOString()
      }
      if (meta.retryCount !== undefined) record.retryCount = meta.retryCount
      if (meta.nextRetryAt !== undefined) record.nextRetryAt = meta.nextRetryAt
      if (meta.lastError !== undefined) record.lastError = meta.lastError
      if (meta.evidenceAttemptId) {
        record.evidenceAttemptIds = [...new Set([
          ...(record.evidenceAttemptIds || []), meta.evidenceAttemptId,
        ])]
      }
      store.put(record)
    }

    tx.oncomplete = () => {
      db.close()
      resolve(true)
    }
    tx.onabort = tx.onerror = () => {
      db.close()
      reject(tx.error)
    }
  })

  if (updated) notifyQueueChanged()
  return updated
}

/**
 * Removes a successfully synchronized submission from IndexedDB.
 */
export async function removeSyncedSubmission(localId) {
  if (!localId) return
  const db = await openSyncDatabase()

  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).delete(localId)

    tx.oncomplete = () => {
      db.close()
      resolve()
    }
    tx.onabort = tx.onerror = () => {
      db.close()
      reject(tx.error)
    }
  })

  notifyQueueChanged()
}

/**
 * Subscribes to IndexedDB outbox queue changes in the current tab.
 */
export function subscribeOfflineQueueChanges(listener) {
  if (typeof window === 'undefined' || typeof listener !== 'function') {
    return () => {}
  }
  window.addEventListener(QUEUE_CHANGE_EVENT, listener)
  return () => window.removeEventListener(QUEUE_CHANGE_EVENT, listener)
}
