import { addDoc, collection, serverTimestamp } from 'firebase/firestore'
import { db } from './services'

export const WATER_QUALITY_TAGS = Object.freeze([
  { id: 'discolored', label: 'Discolored Water' },
  { id: 'foul_odor', label: 'Foul Odor' },
  { id: 'low_pressure', label: 'Low Pressure' },
  { id: 'sewage_mix', label: 'Sewage Mix' },
])

function toMillis(ts) {
  if (!ts) return null
  if (typeof ts?.toDate === 'function') return ts.toDate().getTime()
  if (ts instanceof Date) return ts.getTime()
  if (typeof ts?.seconds === 'number') return ts.seconds * 1000
  const parsed = new Date(ts).getTime()
  return Number.isNaN(parsed) ? null : parsed
}

/**
 * Checks if 3+ contamination-tagged Water Leakage reports occur in the same ward within 6 hours.
 */
export function detectWaterQualityAdvisories(
  complaints = [],
  nowMs = Date.now(),
  windowHours = 6,
  minReports = 3
) {
  const cutoffMs = nowMs - windowHours * 3600000
  const byWard = new Map()

  for (const c of complaints) {
    if (!c) continue
    const tags = Array.isArray(c.waterQualityTags) ? c.waterQualityTags.filter(Boolean) : []
    if (tags.length === 0) continue

    const createdMs = toMillis(c.createdAt)
    if (createdMs !== null && createdMs < cutoffMs) continue

    const wardKey = c.wardId || c.ward || c.wardName || 'General'
    if (!byWard.has(wardKey)) {
      byWard.set(wardKey, {
        wardId: wardKey,
        wardName: c.wardName || wardKey,
        tickets: [],
        tagSet: new Set(),
      })
    }
    const group = byWard.get(wardKey)
    group.tickets.push(c)
    tags.forEach((t) => group.tagSet.add(t))
  }

  const advisories = []
  for (const group of byWard.values()) {
    if (group.tickets.length >= minReports) {
      advisories.push({
        wardId: group.wardId,
        wardName: group.wardName,
        count: group.tickets.length,
        tags: Array.from(group.tagSet),
        ticketIds: group.tickets.map((t) => t.id).filter(Boolean),
      })
    }
  }
  return advisories
}

/**
 * One-click approval to broadcast a high-priority Water Quality Advisory for a ward.
 */
export async function approveWaterQualityBroadcast({
  advisory,
  actorUid,
  customDb = db,
}) {
  if (!advisory) throw new Error('Missing advisory details')
  await addDoc(collection(customDb, 'broadcasts'), {
    title: `Water Quality Advisory: ${advisory.wardName}`,
    message: `${advisory.count} contamination-tagged water reports (${advisory.tags.join(', ')}) detected in ${advisory.wardName} within 6 hours. Boil water before use.`,
    severity: 'emergency',
    targetType: 'ward',
    wardId: advisory.wardId,
    active: true,
    source: 'water_quality_advisory',
    approvedBy: actorUid || null,
    createdAt: serverTimestamp(),
  })
}
