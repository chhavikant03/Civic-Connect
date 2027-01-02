import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getDoc: vi.fn(),
  setDoc: vi.fn(),
}))

vi.mock('firebase/firestore', () => ({
  collection: vi.fn(),
  doc: vi.fn(() => 'equityConfigurations/default'),
  getDoc: mocks.getDoc,
  getDocs: vi.fn(),
  setDoc: mocks.setDoc,
  serverTimestamp: vi.fn(() => 'SERVER_TS'),
}))

vi.mock('./services', () => ({ db: {} }))

import { getEquityConfig, saveEquityConfig } from './equityAnalyzer'
import { DEFAULT_EQUITY_WEIGHTS, DEFAULT_UNDERSERVED_THRESHOLDS } from '@/config/equityAnalyzer'

describe('equityAnalyzer configuration fallback and default-weight merging (Issue #964)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.setDoc.mockResolvedValue(undefined)
  })

  it('returns default weights and thresholds when config doc does not exist', async () => {
    mocks.getDoc.mockResolvedValueOnce({ exists: () => false })
    const cfg = await getEquityConfig()
    expect(cfg.weights).toEqual(DEFAULT_EQUITY_WEIGHTS)
    expect(cfg.thresholds).toEqual(DEFAULT_UNDERSERVED_THRESHOLDS)
  })

  it('merges partial custom weights with defaults on get and save', async () => {
    mocks.getDoc.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ weights: { resolutionRate: 0.9 } }),
    })

    const cfg = await getEquityConfig()
    expect(cfg.weights.resolutionRate).toBe(0.9)
    expect(cfg.thresholds).toEqual(DEFAULT_UNDERSERVED_THRESHOLDS)

    const saved = await saveEquityConfig({ weights: { resolutionRate: 0.5 } }, { uid: 'adm-1' })
    expect(saved.weights.resolutionRate).toBe(0.5)
    expect(mocks.setDoc).toHaveBeenCalledTimes(1)
  })
})
