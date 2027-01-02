import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  addDoc: vi.fn(),
}))

vi.mock('firebase/firestore', () => ({
  collection: vi.fn(() => 'municipalAssets-col'),
  doc: vi.fn(),
  addDoc: mocks.addDoc,
  updateDoc: vi.fn(),
  onSnapshot: vi.fn(),
  query: vi.fn(),
  orderBy: vi.fn(),
  arrayUnion: vi.fn(),
  serverTimestamp: vi.fn(() => 'SERVER_TS'),
  writeBatch: vi.fn(),
}))

vi.mock('./services', () => ({ db: {} }))
vi.mock('./complaintEvents', () => ({ addComplaintEventToBatch: vi.fn() }))

import { createMunicipalAsset } from './municipalAssets'

describe('municipalAssets creation validation and ID fallback (Issue #966)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.addDoc.mockResolvedValue({ id: 'doc-1' })
  })

  it('rejects invalid asset input without calling addDoc', async () => {
    await expect(createMunicipalAsset({ name: '' }, 'user-1')).rejects.toThrow()
    expect(mocks.addDoc).not.toHaveBeenCalled()
  })

  it('creates valid asset with deterministic ID fallback when assetId is omitted', async () => {
    const res = await createMunicipalAsset(
      { name: 'Main St Lamp', category: 'Streetlight' },
      'user-1'
    )
    expect(res.id).toBe('doc-1')
    expect(res.assetId).toMatch(/^STR-\d{6}-[A-Z0-9]{4}$/)
    expect(mocks.addDoc).toHaveBeenCalledTimes(1)
  })
})
