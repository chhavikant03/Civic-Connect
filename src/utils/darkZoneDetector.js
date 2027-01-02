const DARK_ZONE_CATEGORIES = new Set(['streetlight issues', 'electricity'])
const CLOSED_STATUSES = new Set(['resolved', 'rejected', 'merged - duplicate'])

function toRad(deg) {
  return (deg * Math.PI) / 180
}

export function haversineDistanceMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000
  const dLat = toRad(lat2 - lat1)
  const dLng = toRad(lng2 - lng1)
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2)
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

export function extractCoordinates(complaint) {
  if (!complaint) return null
  const lat = Number(
    complaint.latitude ?? complaint.lat ?? complaint.location?.latitude ?? complaint.location?.lat
  )
  const lng = Number(
    complaint.longitude ?? complaint.lng ?? complaint.location?.longitude ?? complaint.location?.lng
  )
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  if (lat === 0 && lng === 0) return null
  return { lat, lng }
}

/**
 * Returns true during evening/night hours (18:00 - 05:59 local time).
 */
export function isNightOrEveningHours(date = new Date()) {
  const hour = date.getHours()
  return hour >= 18 || hour < 6
}

export function isDarkZoneCandidate(complaint) {
  if (!complaint) return false
  const status = String(complaint.status || '').trim().toLowerCase()
  if (CLOSED_STATUSES.has(status)) return false

  const category = String(complaint.category || '').trim().toLowerCase()
  const department = String(complaint.department || '').trim().toLowerCase()
  const matchesType = DARK_ZONE_CATEGORIES.has(category) || department === 'electricity'
  if (!matchesType) return false

  return extractCoordinates(complaint) !== null
}

/**
 * Clusters unresolved Streetlight Issues & Electricity tickets within `radiusMeters` (default 150m).
 * Returns clusters with >= 2 tickets.
 */
export function detectDarkZones(complaints = [], radiusMeters = 150) {
  const candidates = complaints
    .filter(isDarkZoneCandidate)
    .map((c) => ({ complaint: c, coords: extractCoordinates(c) }))

  const visited = new Set()
  const zones = []

  for (let i = 0; i < candidates.length; i++) {
    if (visited.has(i)) continue
    const cluster = [candidates[i]]
    visited.add(i)

    for (let j = i + 1; j < candidates.length; j++) {
      if (visited.has(j)) continue
      const dist = haversineDistanceMeters(
        candidates[i].coords.lat,
        candidates[i].coords.lng,
        candidates[j].coords.lat,
        candidates[j].coords.lng
      )
      if (dist <= radiusMeters) {
        cluster.push(candidates[j])
        visited.add(j)
      }
    }

    if (cluster.length >= 2) {
      const avgLat = cluster.reduce((sum, item) => sum + item.coords.lat, 0) / cluster.length
      const avgLng = cluster.reduce((sum, item) => sum + item.coords.lng, 0) / cluster.length
      zones.push({
        id: `dark-zone-${zones.length + 1}`,
        center: { lat: avgLat, lng: avgLng },
        radiusMeters,
        tickets: cluster.map((item) => item.complaint),
        ticketIds: cluster.map((item) => item.complaint.id).filter(Boolean),
        positions: cluster.map((item) => [item.coords.lat, item.coords.lng]),
      })
    }
  }

  return zones
}

/**
 * Returns a Set of complaint IDs that belong to any detected Dark Zone cluster.
 */
export function getHighRiskDarkZoneTicketIds(complaints = [], radiusMeters = 150) {
  const zones = detectDarkZones(complaints, radiusMeters)
  const ids = new Set()
  zones.forEach((zone) => {
    zone.ticketIds.forEach((id) => ids.add(id))
  })
  return ids
}
