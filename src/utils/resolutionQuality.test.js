import { describe, expect, it } from 'vitest'
import {
  DEFAULT_RESOLUTION_QUALITY_WEIGHTS,
  evaluateResolutionQuality,
} from './resolutionQuality'

describe('evaluateResolutionQuality', () => {
  const completeComplaint = {
    resolutionNotes: 'The damaged road section was repaired and inspected. All reported potholes were filled and the surface was checked for safety.',
    resolutionProof: {
      downloadUrl: 'https://example.com/proof.jpg',
    },
    feedback: {
      rating: 5,
      tags: ['Clean Work'],
    },
  }

  it('returns a perfect score for a complete, positively reviewed resolution', () => {
    const result = evaluateResolutionQuality(completeComplaint)

    expect(result.score).toBe(100)
    expect(result.requiresVerification).toBe(false)
    expect(result.flags).toEqual([])
  })

  it('flags missing evidence', () => {
    const result = evaluateResolutionQuality({
      ...completeComplaint,
      resolutionProof: null,
    })

    expect(result.breakdown.evidence.score).toBe(0)
    expect(result.requiresVerification).toBe(true)
    expect(result.flags).toContain('MISSING_RESOLUTION_EVIDENCE')
  })

  it('flags missing documentation', () => {
    const result = evaluateResolutionQuality({
      ...completeComplaint,
      resolutionNotes: '',
    })

    expect(result.breakdown.documentation.score).toBe(0)
    expect(result.flags).toContain('MISSING_RESOLUTION_DOCUMENTATION')
  })

  it('incorporates negative citizen feedback', () => {
    const result = evaluateResolutionQuality({
      ...completeComplaint,
      feedback: {
        rating: 1,
        tags: ['Incomplete', 'Delayed'],
      },
    })

    expect(result.breakdown.feedback.score).toBe(0)
    expect(result.flags).toContain('CITIZEN_REPORTED_INCOMPLETE')
    expect(result.requiresVerification).toBe(true)
  })

  it('uses a neutral feedback score when feedback is unavailable', () => {
    const result = evaluateResolutionQuality({
      ...completeComplaint,
      feedback: null,
    })

    expect(result.breakdown.feedback.score).toBe(50)
    expect(result.feedbackAvailable).toBe(false)
  })

  it('supports configurable scoring weights', () => {
    const result = evaluateResolutionQuality(completeComplaint, {
      evidence: 70,
      documentation: 20,
      feedback: 10,
    })

    expect(result.score).toBe(100)
    expect(result.breakdown.evidence.weight).toBe(70)
  })

  it('rejects invalid scoring weights', () => {
    expect(() =>
      evaluateResolutionQuality(completeComplaint, {
        evidence: -1,
      })
    ).toThrow('Scoring weights must be non-negative numbers.')

    expect(() =>
      evaluateResolutionQuality(completeComplaint, {
        evidence: 0,
        documentation: 0,
        feedback: 0,
      })
    ).toThrow('At least one scoring weight must be greater than zero.')
  })

  it('keeps scores within 0 and 100', () => {
    const result = evaluateResolutionQuality({
      resolutionNotes: '',
      resolutionProof: null,
      feedback: { rating: 1, tags: ['Incomplete', 'Delayed'] },
    })

    expect(result.score).toBeGreaterThanOrEqual(0)
    expect(result.score).toBeLessThanOrEqual(100)
  })

  it('uses the expected default weights', () => {
    expect(DEFAULT_RESOLUTION_QUALITY_WEIGHTS).toEqual({
      evidence: 40,
      documentation: 35,
      feedback: 25,
    })
  })
})
