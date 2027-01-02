import { parseCoordinates, pointInPolygon } from './geo'

function isValidRing(ring) {
  if (!Array.isArray(ring) || ring.length < 4) return false

  const validPoints = ring.every(
    (point) =>
      Array.isArray(point) &&
      point.length >= 2 &&
      Number.isFinite(point[0]) &&
      Number.isFinite(point[1]) &&
      point[0] >= -180 &&
      point[0] <= 180 &&
      point[1] >= -90 &&
      point[1] <= 90,
  )

  if (!validPoints) return false

  const first = ring[0]
  const last = ring[ring.length - 1]

  if (first[0] !== last[0] || first[1] !== last[1]) return false

  const uniquePoints = new Set(ring.slice(0, -1).map(([lng, lat]) => `${lng},${lat}`))
  if (uniquePoints.size < 3) return false

  let area = 0
  for (let i = 0; i < ring.length - 1; i++) {
    area += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
  }

  return Math.abs(area) > 1e-12
}

function isValidPolygon(coordinates) {
  return (
    Array.isArray(coordinates) &&
    coordinates.length > 0 &&
    coordinates.every(isValidRing)
  )
}

function validateFeatureCollection(featureCollection) {
  if (
    !featureCollection ||
    featureCollection.type !== 'FeatureCollection' ||
    !Array.isArray(featureCollection.features) ||
    featureCollection.features.length === 0
  ) {
    throw new Error('A non-empty GeoJSON FeatureCollection is required')
  }

  const ids = new Set()

  for (const feature of featureCollection.features) {
    const id = feature?.properties?.wardId || feature?.id

    if (!id || typeof id !== 'string' || ids.has(id)) {
      throw new Error('Every service area must have a unique string ID')
    }
    ids.add(id)

    const geometry = feature?.geometry
    if (!geometry) throw new Error(`Invalid geometry for service area ${id}`)

    const valid =
      geometry.type === 'Polygon'
        ? isValidPolygon(geometry.coordinates)
        : geometry.type === 'MultiPolygon' &&
          Array.isArray(geometry.coordinates) &&
          geometry.coordinates.length > 0 &&
          geometry.coordinates.every(isValidPolygon)

    if (!valid) {
      throw new Error(`Invalid polygon definition for service area ${id}`)
    }
  }
}

/**
 * Validates a complaint location against configured municipal service areas.
 * GeoJSON polygon coordinates must use [longitude, latitude].
 */
export function validateMunicipalServiceCoverage(
  coordinates,
  featureCollection,
  department = null,
) {
  const parsed = parseCoordinates(coordinates)

  if (!parsed) {
    return {
      validCoordinates: false,
      inJurisdiction: false,
      status: 'INVALID_COORDINATES',
      matchedAreas: [],
      selectedArea: null,
      departmentEligible: false,
    }
  }

  validateFeatureCollection(featureCollection)

  const point = [parsed.lng, parsed.lat]

  const matchedAreas = featureCollection.features
    .filter((feature) => pointInPolygon(point, feature))
    .map((feature) => {
      const properties = feature.properties || {}
      return {
        id: properties.wardId || feature.id,
        name: properties.wardName || properties.zoneName || feature.id,
        zoneName: properties.zoneName || null,
        priority: Number.isFinite(properties.priority) ? properties.priority : 0,
        eligibleDepartments:
          properties.eligibleDepartments || properties.departments || [],
      }
    })
    .sort(
      (a, b) =>
        b.priority - a.priority || a.id.localeCompare(b.id),
    )

  const selectedArea = matchedAreas[0] || null
  const departmentEligible = department
    ? Boolean(
        selectedArea &&
          selectedArea.eligibleDepartments.some(
            (item) => String(item).toLowerCase() === String(department).toLowerCase(),
          ),
      )
    : null

  return {
    validCoordinates: true,
    inJurisdiction: matchedAreas.length > 0,
    status: matchedAreas.length > 0 ? 'SUPPORTED' : 'OUTSIDE_SERVICE_AREA',
    matchedAreas,
    selectedArea,
    departmentEligible,
  }
}
