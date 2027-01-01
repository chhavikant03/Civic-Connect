import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getDocs: vi.fn(),
  isValidAssetCode: vi.fn(),
}))

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db, col) => col),
  doc: vi.fn(),
  addDoc: vi.fn(),
  getDocs: mocks.getDocs,
  updateDoc: vi.fn(),
  query: vi.fn((c) => c),
  where: vi.fn(),
  orderBy: vi.fn(),
  onSnapshot: vi.fn(),
  serverTimestamp: vi.fn(),
  limit: vi.fn(),
}))

vi.mock('./services', () => ({ db: {} }))
vi.mock('@/utils/infrastructureQr', () => ({
  filterPublicAssetFields: vi.fn((a) => a),
  filterPublicInspectionFields: vi.fn((i) => i),
  generateAssetCode: vi.fn(),
  generateQrCodeId: vi.fn(),
  isValidAssetCode: mocks.isValidAssetCode,
}))

import { getPublicAssetByCode } from './infrastructureAssets'

describe('infrastructureAssets public lookup guardrails (Issue #965)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns invalid_code without querying Firestore when code is invalid', async () => {
    mocks.isValidAssetCode.mockReturnValue(false)
    const res = await getPublicAssetByCode('bad!')
    expect(res).toEqual({ status: 'invalid_code', asset: null, inspections: [] })
    expect(mocks.getDocs).not.toHaveBeenCalled()
  })

  it('returns not_found when no matching asset exists', async () => {
    mocks.isValidAssetCode.mockReturnValue(true)
    mocks.getDocs.mockResolvedValueOnce({ empty: true, docs: [] })

    const res = await getPublicAssetByCode('ast-001')
    expect(res).toEqual({ status: 'not_found', asset: null, inspections: [] })
    expect(mocks.getDocs).toHaveBeenCalledTimes(1)
  })
})
