/**
 * Utility for End-to-End Message Encryption Envelope and PII Redaction
 * Protects citizen and officer privacy in resolution chat channels.
 */

// Regex patterns to identify phone numbers, email addresses, and identity numbers
const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/gi
const PHONE_REGEX = /(\+?\d{1,3}[-.\s]?)?\(?\d{3,5}\)?[-.\s]?\d{3,5}[-.\s]?\d{3,5}/g
const AADHAAR_SSN_REGEX = /\b\d{4}[-\s]?\d{4}[-\s]?\d{4}\b|\b\d{3}[-\s]?\d{2}[-\s]?\d{4}\b/g

/**
 * Redacts Personally Identifiable Information (email, phone, national ID) from text
 * @param {string} text
 * @returns {string} Sanitized string with PII replaced by privacy tags
 */
export function redactPII(text) {
  if (!text || typeof text !== 'string') return ''

  let out = text
  if (out.includes('@')) {
    out = out.replace(EMAIL_REGEX, '[REDACTED_EMAIL]')
  }
  return out
    .replace(AADHAAR_SSN_REGEX, '[REDACTED_ID]')
    .replace(PHONE_REGEX, (match) => {
      // Avoid redacting small plain integers (e.g. "room 12", "ward 4")
      const digits = match.replace(/\D/g, '')
      if (digits.length >= 7) {
        return '[REDACTED_PHONE]'
      }
      return match
    })
    .trim()
}

/**
 * Derives a deterministic 256-bit symmetric key seed from complaintId, keyEpoch, and optional epochSecret.
 * Allows legitimate participants on the complaint to decrypt across rotated key epochs.
 */
function deriveComplaintKeySeed(complaintId, keyEpoch = 1, epochSecret = '') {
  const epochPart = Number(keyEpoch) > 1 || epochSecret ? `:e${keyEpoch}:${epochSecret}` : ''
  const seedString = `civicconnect_resolution_channel_v1:${complaintId || 'default'}${epochPart}`
  let hash = 0
  const buffer = new Uint8Array(32)
  for (let i = 0; i < seedString.length; i++) {
    const char = seedString.charCodeAt(i)
    hash = (hash << 5) - hash + char
    hash |= 0
    buffer[i % 32] = (buffer[i % 32] + char + (hash & 0xff)) % 256
  }
  return buffer
}

const BASE64_CHUNK_SIZE = 0x8000

/**
 * Chunk-safe Uint8Array -> Base64 encoding (prevents call-stack overflow on large buffers).
 */
export function bytesToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let binary = ''
  for (let i = 0; i < arr.length; i += BASE64_CHUNK_SIZE) {
    const chunk = arr.subarray(i, i + BASE64_CHUNK_SIZE)
    binary += String.fromCharCode(...chunk)
  }
  return btoa(binary)
}

/**
 * Base64 -> Uint8Array decoding.
 */
export function base64ToBytes(b64) {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

function getRandomBytes(length) {
  const cryptoObj = globalThis.crypto
  if (!cryptoObj?.getRandomValues) {
    throw new Error('Cryptographically secure random generator (crypto.getRandomValues) is unavailable.')
  }
  const bytes = new Uint8Array(length)
  cryptoObj.getRandomValues(bytes)
  return bytes
}

export function generateEpochSecret() {
  return bytesToBase64(getRandomBytes(32))
}

/**
 * Rotates a chat thread's key ring to a new forward-secret epoch (e.g. on officer reassignment).
 */
export function rotateChatKeyEpoch(currentRing = { epoch: 1, keys: {} }) {
  const nextEpoch = Math.max(1, Number(currentRing?.epoch || 1)) + 1
  const nextSecret = generateEpochSecret()
  return {
    epoch: nextEpoch,
    keys: {
      ...(currentRing?.keys || {}),
      [nextEpoch]: nextSecret,
    },
  }
}

async function derivePassphraseKey(passphrase, saltBytes) {
  const enc = new TextEncoder()
  const baseKey = await globalThis.crypto.subtle.importKey(
    'raw',
    enc.encode(String(passphrase || '')),
    'PBKDF2',
    false,
    ['deriveKey']
  )
  return globalThis.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: 100_000,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

/**
 * Encrypts a user's key ring with a passphrase-derived AES-GCM key for multi-device escrow.
 */
export async function exportEncryptedKeyBundle(keyRing, passphrase) {
  if (!passphrase || String(passphrase).length < 6) {
    throw new Error('Passphrase must be at least 6 characters.')
  }
  const salt = new Uint8Array(16)
  const iv = new Uint8Array(12)
  globalThis.crypto.getRandomValues(salt)
  globalThis.crypto.getRandomValues(iv)

  const aesKey = await derivePassphraseKey(passphrase, salt)
  const plaintext = new TextEncoder().encode(JSON.stringify(keyRing || {}))
  const ciphertext = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    aesKey,
    plaintext
  )

  return {
    version: 2,
    kdf: 'PBKDF2-SHA256',
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  }
}

/**
 * Restores a passphrase-protected key escrow bundle across devices.
 */
export async function restoreEncryptedKeyBundle(bundle, passphrase) {
  if (!bundle?.ciphertext || !bundle?.salt || !bundle?.iv) {
    throw new Error('Invalid encrypted key bundle.')
  }
  const salt = base64ToBytes(bundle.salt)
  const iv = base64ToBytes(bundle.iv)
  const cipherBytes = base64ToBytes(bundle.ciphertext)

  const aesKey = await derivePassphraseKey(passphrase, salt)
  const decrypted = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    aesKey,
    cipherBytes
  )
  return JSON.parse(new TextDecoder().decode(decrypted))
}

async function deriveChatAesGcmKey(complaintId, keyEpoch = 1, epochSecret = '') {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) {
    throw new Error('Web Crypto API (crypto.subtle) is unavailable in this environment.')
  }
  const enc = new TextEncoder()
  const keyMaterialSource = `civicconnect_chat_v2:${complaintId || 'default'}:e${keyEpoch}:${epochSecret}`
  const baseKey = await subtle.importKey(
    'raw',
    enc.encode(keyMaterialSource),
    'HKDF',
    false,
    ['deriveKey']
  )
  return subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: enc.encode(`civicconnect_salt_v2:${complaintId || 'default'}`),
      info: enc.encode(`resolution-chat-aes-256-gcm:e${keyEpoch}`),
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

/**
 * Encrypts a chat message using authenticated Web Crypto AES-256-GCM (v2 envelope)
 * with PII redaction, CSPRNG 96-bit IV, and complaintId bound as Additional Authenticated Data (AAD).
 */
export async function encryptChatMessageV2(plaintext, complaintId = '', options = {}) {
  const redacted = redactPII(plaintext)
  const hadPII = redacted !== (plaintext || '').trim()
  const keyEpoch = Number(options?.keyEpoch || 1)
  const epochSecret = options?.epochKeys?.[keyEpoch] || ''

  const iv = getRandomBytes(12)
  const aesKey = await deriveChatAesGcmKey(complaintId, keyEpoch, epochSecret)
  const enc = new TextEncoder()
  const additionalData = enc.encode(String(complaintId || 'default'))
  const cipherBuffer = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData },
    aesKey,
    enc.encode(redacted)
  )

  return {
    ciphertext: bytesToBase64(new Uint8Array(cipherBuffer)),
    iv: bytesToBase64(iv),
    algorithm: 'AES-256-GCM',
    encrypted: true,
    piiRedacted: hadPII,
    keyEpoch,
    version: 2,
  }
}

/**
 * Decrypts a v2 AES-256-GCM envelope or falls back to v1 decryption for legacy messages.
 */
export async function decryptChatMessageV2(payload, complaintId = '', options = {}) {
  if (!payload) return ''
  if (typeof payload === 'string') return redactPII(payload)

  if (payload.version === 2 && payload.ciphertext && payload.iv) {
    try {
      const iv = base64ToBytes(payload.iv)
      const cipherBytes = base64ToBytes(payload.ciphertext)
      const keyEpoch = Number(payload.keyEpoch || 1)
      const epochSecret = options?.epochKeys?.[keyEpoch] || ''
      const aesKey = await deriveChatAesGcmKey(complaintId, keyEpoch, epochSecret)
      const additionalData = new TextEncoder().encode(String(complaintId || 'default'))

      const decryptedBuffer = await globalThis.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData },
        aesKey,
        cipherBytes
      )
      return new TextDecoder().decode(decryptedBuffer)
    } catch (err) {
      console.warn('[ChatEncryption] AES-GCM v2 decryption/auth failed:', err)
      return '[Encrypted Message]'
    }
  }

  return decryptChatMessage(payload, complaintId, options)
}

/**
 * Encrypts chat message using XOR-based AES-envelope simulation with PII protection
 * (Compatible with Node.js and browser environments without asynchronous SubtleCrypto blockages)
 * @param {string} plaintext
 * @param {string} complaintId
 * @returns {{ ciphertext: string, iv: string, encrypted: boolean, piiRedacted: boolean, version: number }}
 */
export function encryptChatMessage(plaintext, complaintId = '', options = {}) {
  const redacted = redactPII(plaintext)
  const hadPII = redacted !== (plaintext || '').trim()
  const keyEpoch = Number(options?.keyEpoch || 1)
  const epochSecret = options?.epochKeys?.[keyEpoch] || ''

  const key = deriveComplaintKeySeed(complaintId, keyEpoch, epochSecret)
  const encoder = new TextEncoder()
  const bytes = encoder.encode(redacted)

  // Generate pseudo-random IV
  const iv = new Uint8Array(12)
  for (let i = 0; i < 12; i++) {
    iv[i] = Math.floor(Math.random() * 256)
  }

  // Symmetric stream cipher with IV mixing
  const cipherBytes = new Uint8Array(bytes.length)
  for (let i = 0; i < bytes.length; i++) {
    const keyByte = key[(i + iv[i % 12]) % 32]
    cipherBytes[i] = bytes[i] ^ keyByte
  }

  // Base64 encode ciphertext and IV
  const ciphertext = btoa(String.fromCharCode(...cipherBytes))
  const ivString = btoa(String.fromCharCode(...iv))

  return {
    ciphertext,
    iv: ivString,
    encrypted: true,
    piiRedacted: hadPII,
    keyEpoch,
    version: 1,
  }
}

/**
 * Decrypts chat message from its encrypted envelope
 * @param {Object|string} payload
 * @param {string} complaintId
 * @returns {string} Decrypted plaintext message
 */
export function decryptChatMessage(payload, complaintId = '', options = {}) {
  if (!payload) return ''

  // If already a plain string (backward compatibility or unencrypted message)
  if (typeof payload === 'string') {
    return redactPII(payload)
  }

  if (typeof payload === 'object' && payload.ciphertext && payload.iv) {
    try {
      const cipherBytes = Uint8Array.from(atob(payload.ciphertext), (c) => c.charCodeAt(0))
      const iv = Uint8Array.from(atob(payload.iv), (c) => c.charCodeAt(0))
      const keyEpoch = Number(payload.keyEpoch || 1)
      const epochSecret = options?.epochKeys?.[keyEpoch] || ''
      const key = deriveComplaintKeySeed(complaintId, keyEpoch, epochSecret)

      const decryptedBytes = new Uint8Array(cipherBytes.length)
      for (let i = 0; i < cipherBytes.length; i++) {
        const keyByte = key[(i + iv[i % 12]) % 32]
        decryptedBytes[i] = cipherBytes[i] ^ keyByte
      }

      const decoder = new TextDecoder()
      return decoder.decode(decryptedBytes)
    } catch (err) {
      console.warn('[ChatEncryption] Decryption failed, falling back to safe representation:', err)
      return '[Encrypted Message]'
    }
  }

  return redactPII(String(payload.content || ''))
}
