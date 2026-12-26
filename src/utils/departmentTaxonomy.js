/**
 * Single canonical municipal department taxonomy and alias normalizer.
 * Unifies conflicting department strings previously defined across wardRouting,
 * workOrderClustering, dashboardStats, and imageTriage.
 */

export const CANONICAL_DEPARTMENTS = Object.freeze([
  'Roads',
  'Sanitation',
  'Water',
  'Electricity',
  'Public Safety',
  'Parks & Gardens',
  'Town Planning',
  'General Municipal Operations',
])

export const DEPARTMENT_ALIASES = Object.freeze({
  // Roads
  roads: 'Roads',
  'roads & infrastructure': 'Roads',
  'public works department': 'Roads',
  'potholes & roads': 'Roads',
  'potholes & road damage': 'Roads',

  // Sanitation
  sanitation: 'Sanitation',
  'sanitation & waste management': 'Sanitation',
  'waste management & sanitation': 'Sanitation',
  'public health & sanitation': 'Sanitation',
  garbage: 'Sanitation',
  'garbage & sanitation': 'Sanitation',

  // Water
  water: 'Water',
  'water supply': 'Water',
  'water supply & drainage': 'Water',
  'water works & sewerage board': 'Water',
  'water leakage': 'Water',
  drainage: 'Water',

  // Electricity
  electricity: 'Electricity',
  'street lighting': 'Electricity',
  'street lighting & electrical': 'Electricity',
  'electrical & power infrastructure': 'Electricity',
  'streetlight issues': 'Electricity',

  // Public Safety & Enforcement
  'public safety': 'Public Safety',
  'municipal enforcement': 'Public Safety',
  'traffic & mobility': 'Public Safety',
  'traffic issues': 'Public Safety',
  'noise pollution': 'Public Safety',

  // Parks
  'parks & gardens': 'Parks & Gardens',
  'horticulture & city greening': 'Parks & Gardens',

  // Planning / Enforcement
  'town planning': 'Town Planning',
  'urban planning & building': 'Town Planning',
  'enforcement & town planning': 'Town Planning',
  'illegal construction': 'Town Planning',
  encroachment: 'Town Planning',

  // Fallback
  'general municipal operations': 'General Municipal Operations',
  'central municipal administration': 'General Municipal Operations',
  other: 'General Municipal Operations',
})

export const CANONICAL_CATEGORY_TO_DEPARTMENT = Object.freeze({
  Roads: 'Roads',
  'Potholes & Roads': 'Roads',
  'Potholes & Road Damage': 'Roads',
  Sanitation: 'Sanitation',
  Garbage: 'Sanitation',
  'Garbage & Sanitation': 'Sanitation',
  Health: 'Sanitation',
  'Water Supply': 'Water',
  'Water Leakage': 'Water',
  Drainage: 'Water',
  Electricity: 'Electricity',
  'Street Lighting': 'Electricity',
  'Streetlight Issues': 'Electricity',
  'Traffic Issues': 'Public Safety',
  'Noise Pollution': 'Public Safety',
  'Parks & Gardens': 'Parks & Gardens',
  Encroachment: 'Town Planning',
  'Illegal Construction': 'Town Planning',
  Other: 'General Municipal Operations',
})

/**
 * Returns the canonical department name for any legacy alias or raw string.
 */
export function normalizeDepartmentName(rawDepartment) {
  if (!rawDepartment || typeof rawDepartment !== 'string') {
    return 'General Municipal Operations'
  }
  const trimmed = rawDepartment.trim()
  if (!trimmed) return 'General Municipal Operations'
  return DEPARTMENT_ALIASES[trimmed.toLowerCase()] || trimmed
}

/**
 * Resolves the canonical municipal department for a given complaint category.
 */
export function resolveDepartmentForCategory(category) {
  if (!category || typeof category !== 'string') {
    return 'General Municipal Operations'
  }
  const trimmed = category.trim()
  return (
    CANONICAL_CATEGORY_TO_DEPARTMENT[trimmed] ||
    DEPARTMENT_ALIASES[trimmed.toLowerCase()] ||
    'General Municipal Operations'
  )
}

/**
 * Returns all known historical aliases that map to a canonical department,
 * useful for alias-aware Firestore `in` queries.
 */
export function getDepartmentAliases(canonicalDepartment) {
  const canonical = normalizeDepartmentName(canonicalDepartment)
  const matches = new Set([canonical])
  for (const [alias, target] of Object.entries(DEPARTMENT_ALIASES)) {
    if (target === canonical) {
      matches.add(alias)
    }
  }
  return [...matches]
}
