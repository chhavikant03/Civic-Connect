const DEFAULT_RETRYABLE_CODES = new Set([
  'aborted',
  'firestore/aborted',
  'unavailable',
  'firestore/unavailable',
  'deadline-exceeded',
  'firestore/deadline-exceeded',
])

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function runFirestoreTransactionWithRetry(
  runTransaction,
  db,
  updateFunction,
  options = {}
) {
  if (typeof runTransaction !== 'function') {
    throw new TypeError('runTransaction must be a function')
  }

  if (typeof updateFunction !== 'function') {
    throw new TypeError('updateFunction must be a function')
  }

  const {
    maxRetries = 3,
    baseDelayMs = 100,
    maxDelayMs = 2000,
    random = Math.random,
    wait = sleep,
    retryableCodes = DEFAULT_RETRYABLE_CODES,
  } = options

  if (!Number.isInteger(maxRetries) || maxRetries < 0) {
    throw new RangeError('maxRetries must be a non-negative integer')
  }

  if (
    !Number.isFinite(baseDelayMs) ||
    !Number.isFinite(maxDelayMs) ||
    baseDelayMs < 0 ||
    maxDelayMs < baseDelayMs
  ) {
    throw new RangeError('Invalid retry delay configuration')
  }

  for (let attempt = 0; ; attempt += 1) {
    try {
      return await runTransaction(db, updateFunction)
    } catch (error) {
      const code = String(error?.code || '').toLowerCase()

      if (!retryableCodes.has(code) || attempt >= maxRetries) {
        throw error
      }

      const exponentialDelay = Math.min(
        maxDelayMs,
        baseDelayMs * (2 ** attempt)
      )
      const jitter = Math.min(1, Math.max(0, random()))

      await wait(Math.round(exponentialDelay * (0.5 + jitter * 0.5)))
    }
  }
}
