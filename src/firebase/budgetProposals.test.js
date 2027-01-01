import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  onSnapshot: vi.fn(),
  unsub: vi.fn(),
  where: vi.fn((f, op, v) => ({ f, op, v })),
  orderBy: vi.fn((f, d) => ({ f, d })),
}))

vi.mock('firebase/firestore', () => ({
  addDoc: vi.fn(),
  collection: vi.fn((_db, col) => col),
  doc: vi.fn(),
  onSnapshot: mocks.onSnapshot,
  orderBy: mocks.orderBy,
  query: vi.fn((...args) => args),
  runTransaction: vi.fn(),
  serverTimestamp: vi.fn(),
  where: mocks.where,
}))

vi.mock('./services', () => ({ db: {} }))

import { subscribeBudgetProposals } from './budgetProposals'

describe('budgetProposals subscription filtering and vote sorting (Issue #962)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('filters by wardId, sorts deterministically by votesCount desc, and returns unsubscribe', () => {
    let onNextCb
    mocks.onSnapshot.mockImplementation((_q, onNext) => {
      onNextCb = onNext
      return mocks.unsub
    })

    const onData = vi.fn()
    const unsub = subscribeBudgetProposals('WARD-01', onData, vi.fn())
    expect(mocks.where).toHaveBeenCalledWith('wardId', '==', 'WARD-01')

    onNextCb({
      docs: [
        { id: 'p-1', data: () => ({ title: 'Low', votesCount: 2 }) },
        { id: 'p-2', data: () => ({ title: 'High', votesCount: 10 }) },
        { id: 'p-3', data: () => ({ title: 'Missing' }) },
      ],
    })

    expect(onData).toHaveBeenCalledWith([
      { id: 'p-2', title: 'High', votesCount: 10 },
      { id: 'p-1', title: 'Low', votesCount: 2 },
      { id: 'p-3', title: 'Missing' },
    ])

    unsub()
    expect(mocks.unsub).toHaveBeenCalledTimes(1)
  })
})
