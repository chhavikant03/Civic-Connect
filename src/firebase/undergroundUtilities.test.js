import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getDocs: vi.fn(),
  getDoc: vi.fn(),
  batchSet: vi.fn(),
  batchUpdate: vi.fn(),
  batchCommit: vi.fn(),
  detectSpatialConflicts: vi.fn(),
}))

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db, ...segs) => segs.join('/')),
  doc: vi.fn((_db, col, id) => `${col}/${id}`),
  getDocs: mocks.getDocs,
  getDoc: mocks.getDoc,
  setDoc: vi.fn(),
  updateDoc: vi.fn(),
  addDoc: vi.fn(),
  deleteDoc: vi.fn(),
  onSnapshot: vi.fn(),
  query: vi.fn((c) => c),
  orderBy: vi.fn(),
  where: vi.fn(),
  writeBatch: vi.fn(() => ({
    set: mocks.batchSet,
    update: mocks.batchUpdate,
    commit: mocks.batchCommit,
  })),
  serverTimestamp: vi.fn(() => 'SERVER_TS'),
}))

vi.mock('./services', () => ({ db: {} }))
vi.mock('./notifications', () => ({ addNotificationToBatch: vi.fn() }))
vi.mock('@/utils/utilityGeospatial', () => ({
  buildConflictKey: vi.fn((e, u) => `${e}__${u}`),
  detectSpatialConflicts: mocks.detectSpatialConflicts,
}))

import {
  runConflictAnalysisForExcavation,
  updateConflictStatus,
} from './undergroundUtilities'

describe('undergroundUtilities geospatial conflict persistence (Issue #971)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getDocs.mockResolvedValue({ docs: [] })
    mocks.getDoc.mockResolvedValue({ exists: () => false })
    mocks.batchCommit.mockResolvedValue(undefined)
    mocks.detectSpatialConflicts.mockReturnValue([])
  })

  it('persists new conflicts deterministically via writeBatch', async () => {
    const conflict = {
      conflictKey: 'ex-1__ut-1',
      excavationId: 'ex-1',
      utilityId: 'ut-1',
      excavationCode: 'EX-1',
      excavationName: 'Main St Dig',
      utilityCode: 'UT-1',
      utilityName: 'Water Main',
      riskLevel: 'medium',
    }
    mocks.detectSpatialConflicts.mockReturnValueOnce([conflict])

    await runConflictAnalysisForExcavation({ id: 'ex-1' }, { uid: 'adm-1' })
    expect(mocks.batchSet).toHaveBeenCalled()
    expect(mocks.batchCommit).toHaveBeenCalledTimes(1)
  })

  it('throws when updating a non-existent conflict record', async () => {
    await expect(updateConflictStatus('c-1', 'cleared', '')).rejects.toThrow(
      /Conflict record not found/i
    )
  })
})
