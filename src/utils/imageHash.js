import { collection, getDocs, limit, query, where } from 'firebase/firestore'
import { parseTimestamp } from './sla'

export const PHASH_SIMILARITY_THRESHOLD = 5
export const PHASH_LOOKBACK_DAYS = 30
const LOOKBACK_MS = PHASH_LOOKBACK_DAYS * 24 * 60 * 60 * 1000

/**
 * Computes a 64-bit perceptual difference hash (dHash) as a 16-character hex string
 * on an HTML canvas (9x8 grayscale comparison).
 */
export async function computeDHash(fileOrBlob) {
  if (!fileOrBlob || typeof document === 'undefined' || typeof Image === 'undefined') {
    return null
  }

  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => {
      const img = new Image()
      img.onload = () => {
        try {
          const width = 9
          const height = 8
          const canvas = document.createElement('canvas')
          canvas.width = width
          canvas.height = height
          const ctx = canvas.getContext('2d')
          if (!ctx) {
            resolve(null)
            return
          }

          ctx.drawImage(img, 0, 0, width, height)
          const { data } = ctx.getImageData(0, 0, width, height)

          const gray = new Float32Array(width * height)
          for (let i = 0; i < width * height; i++) {
            const r = data[i * 4]
            const g = data[i * 4 + 1]
            const b = data[i * 4 + 2]
            gray[i] = 0.299 * r + 0.587 * g + 0.114 * b
          }

          let hex = ''
          let nibble = 0
          let bitCount = 0

          for (let y = 0; y < height; y++) {
            for (let x = 0; x < width - 1; x++) {
              const left = gray[y * width + x]
              const right = gray[y * width + x + 1]
              nibble = (nibble << 1) | (left > right ? 1 : 0)
              bitCount += 1
              if (bitCount === 4) {
                hex += nibble.toString(16)
                nibble = 0
                bitCount = 0
              }
            }
          }

          resolve(hex)
        } catch {
          resolve(null)
        }
      }
      img.onerror = () => resolve(null)
      img.src = reader.result
    }
    reader.onerror = () => resolve(null)
    reader.readAsDataURL(fileOrBlob)
  })
}

/**
 * Computes bitwise Hamming distance between two 64-bit hex perceptual hashes.
 */
export function hammingDistanceHex(hashA, hashB) {
  if (typeof hashA !== 'string' || typeof hashB !== 'string') return Infinity
  const a = hashA.trim().toLowerCase()
  const b = hashB.trim().toLowerCase()
  if (a.length !== 16 || b.length !== 16) return Infinity

  let distance = 0
  for (let i = 0; i < 16; i++) {
    const valA = parseInt(a[i], 16)
    const valB = parseInt(b[i], 16)
    if (Number.isNaN(valA) || Number.isNaN(valB)) return Infinity
    let xor = valA ^ valB
    while (xor > 0) {
      distance += xor & 1
      xor >>= 1
    }
  }
  return distance
}

/**
 * Filters recent 30-day complaints in the same ward for perceptual hash matches
 * with Hamming distance <= threshold (default 5).
 */
export function findSimilarWardPhotoMatches({
  phash,
  wardId = null,
  recentComplaints = [],
  threshold = PHASH_SIMILARITY_THRESHOLD,
  nowMs = Date.now(),
}) {
  if (!phash || !Array.isArray(recentComplaints)) return []
  const normalizedWard = wardId ? String(wardId).trim().toUpperCase() : null
  const matches = []

  for (const complaint of recentComplaints) {
    if (!complaint?.photoPhash) continue
    if (normalizedWard) {
      const cWard = String(complaint.wardId || complaint.ward || '').trim().toUpperCase()
      if (cWard !== normalizedWard) continue
    }

    const createdMs = parseTimestamp(complaint.createdAt)
    if (createdMs && nowMs - createdMs > LOOKBACK_MS) continue

    const distance = hammingDistanceHex(phash, complaint.photoPhash)
    if (distance <= threshold) {
      matches.push({
        issueId: complaint.id,
        complaintId: complaint.complaintId || complaint.id,
        hammingDistance: distance,
      })
    }
  }

  return matches.sort((a, b) => a.hammingDistance - b.hammingDistance)
}

/**
 * Queries recent complaints in the same ward from Firestore and checks for recycled/duplicate photos.
 */
export async function checkWardRecycledPhoto({
  db,
  phash,
  wardId = null,
  threshold = PHASH_SIMILARITY_THRESHOLD,
}) {
  if (!db || !phash) return []
  try {
    const q = wardId
      ? query(collection(db, 'issues'), where('wardId', '==', wardId), limit(150))
      : query(collection(db, 'issues'), limit(150))
    const snap = await getDocs(q)
    const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
    return findSimilarWardPhotoMatches({
      phash,
      wardId,
      recentComplaints: docs,
      threshold,
    })
  } catch {
    return []
  }
}
