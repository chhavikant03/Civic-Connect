export const DEFAULT_RESOLUTION_QUALITY_WEIGHTS = {
  evidence: 40,
  documentation: 35,
  feedback: 25,
}

const clamp = (value, min = 0, max = 100) =>
  Math.min(max, Math.max(min, value))

function getEvidenceScore(proof) {
  const items = Array.isArray(proof) ? proof : proof ? [proof] : []
  const valid = items.filter((item) =>
    item && (item.downloadUrl || item.path)
  )

  return {
    score: valid.length > 0 ? 100 : 0,
    complete: valid.length > 0,
  }
}

function getDocumentationScore(notes) {
  const text = typeof notes === 'string' ? notes.trim() : ''

  if (!text) return 0
  if (text.length < 50) return 50
  if (text.length < 150) return 75
  return 100
}

function getFeedbackScore(feedback) {
  if (!feedback || ![1, 3, 5].includes(feedback.rating)) {
    return { score: 50, available: false }
  }

  let score = feedback.rating * 20
  const tags = Array.isArray(feedback.tags) ? feedback.tags : []

  if (tags.includes('Incomplete')) score -= 25
  if (tags.includes('Delayed')) score -= 10

  return { score: clamp(score), available: true }
}

export function evaluateResolutionQuality(
  complaint,
  weights = DEFAULT_RESOLUTION_QUALITY_WEIGHTS
) {
  const normalizedWeights = {
    ...DEFAULT_RESOLUTION_QUALITY_WEIGHTS,
    ...weights,
  }

  const entries = Object.entries(normalizedWeights)

  if (entries.some(([, value]) =>
    !Number.isFinite(value) || value < 0
  )) {
    throw new Error('Scoring weights must be non-negative numbers.')
  }

  const totalWeight = entries.reduce((sum, [, value]) => sum + value, 0)

  if (totalWeight <= 0) {
    throw new Error('At least one scoring weight must be greater than zero.')
  }

  const evidence = getEvidenceScore(
    complaint?.resolutionProof ?? complaint?.resolutionPhotos
  )
  const documentation = getDocumentationScore(complaint?.resolutionNotes)
  const feedback = getFeedbackScore(complaint?.feedback)

  const criteria = {
    evidence: evidence.score,
    documentation,
    feedback: feedback.score,
  }

  const breakdown = {}

  for (const [key, weight] of entries) {
    breakdown[key] = {
      score: criteria[key],
      weight,
      weightedScore: criteria[key] * (weight / totalWeight),
    }
  }

  const score = Math.round(
    Object.values(breakdown).reduce(
      (sum, item) => sum + item.weightedScore,
      0
    )
  )

  const flags = []

  if (!evidence.complete) flags.push('MISSING_RESOLUTION_EVIDENCE')
  if (documentation === 0) flags.push('MISSING_RESOLUTION_DOCUMENTATION')
  if (complaint?.feedback?.tags?.includes('Incomplete')) {
    flags.push('CITIZEN_REPORTED_INCOMPLETE')
  }
  if (feedback.available && feedback.score < 40) {
    flags.push('LOW_CITIZEN_SATISFACTION')
  }

  return {
    score: clamp(score),
    breakdown,
    feedbackAvailable: feedback.available,
    requiresVerification: flags.length > 0 || score < 60,
    flags,
  }
}
