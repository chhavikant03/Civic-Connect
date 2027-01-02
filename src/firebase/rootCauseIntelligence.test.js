import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getDocs: vi.fn(),
  orderBy: vi.fn((f, d) => ({ field: f, dir: d })),
  query: vi.fn((c, o) => ({ col: c, order: o })),
}))

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db, col) => col),
  doc: vi.fn(),
  getDoc: vi.fn(),
  getDocs: mocks.getDocs,
  serverTimestamp: vi.fn(),
  writeBatch: vi.fn(),
  orderBy: mocks.orderBy,
  query: mocks.query,
}))

vi.mock('./services', () => ({ db: {} }))

import {
  fetchAllComplaintsForIntelligence,
  fetchPersistedRootCauses,
} from './rootCauseIntelligence'

describe('rootCauseIntelligence data fetching and ordering (Issue #968)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('fetches complaints and handles empty datasets', async () => {
    mocks.getDocs.mockResolvedValueOnce({ docs: [] })
    expect(await fetchAllComplaintsForIntelligence()).toEqual([])

    mocks.getDocs.mockResolvedValueOnce({
      docs: [{ id: 'c-1', data: () => ({ title: 'Leak' }) }],
    })
    expect(await fetchAllComplaintsForIntelligence()).toEqual([{ id: 'c-1', title: 'Leak' }])
  })

  it('fetches persisted root causes ordered by updatedAt desc and propagates errors', async () => {
    mocks.getDocs.mockResolvedValueOnce({
      docs: [{ id: 'rc-1', data: () => ({ summary: 'Pipe age' }) }],
    })

    const res = await fetchPersistedRootCauses()
    expect(mocks.orderBy).toHaveBeenCalledWith('updatedAt', 'desc')
    expect(res).toEqual([{ id: 'rc-1', summary: 'Pipe age' }])

    mocks.getDocs.mockRejectedValueOnce(new Error('Query failed'))
    await expect(fetchPersistedRootCauses()).rejects.toThrow('Query failed')
  })
})
