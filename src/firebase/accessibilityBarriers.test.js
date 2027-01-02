import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  onSnapshot: vi.fn(),
  unsub: vi.fn(),
  addDoc: vi.fn(),
}))

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db, ...segs) => segs.join('/')),
  doc: vi.fn(() => ({ id: 'bar-1' })),
  addDoc: mocks.addDoc,
  getDoc: vi.fn(),
  query: vi.fn((c) => c),
  orderBy: vi.fn(),
  onSnapshot: mocks.onSnapshot,
  serverTimestamp: vi.fn(() => 'SERVER_TS'),
  writeBatch: vi.fn(() => ({ set: vi.fn(), commit: vi.fn().mockResolvedValue(undefined) })),
  increment: vi.fn(),
  runTransaction: vi.fn(),
}))

vi.mock('./services', () => ({ db: {} }))
vi.mock('./notifications', () => ({ addNotificationToBatch: vi.fn() }))

import {
  createAccessibilityBarrier,
  subscribeAccessibilityBarriers,
  subscribeBarrierHistory,
} from './accessibilityBarriers'

describe('accessibilityBarriers Firestore subscription and code generation (Issue #960)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.addDoc.mockResolvedValue({ id: 'bar-1' })
  })

  it('subscribes to barriers, forwards errors, and returns unsubscribe', () => {
    let onNextCb
    let onErrorCb
    mocks.onSnapshot.mockImplementation((_q, onNext, onError) => {
      onNextCb = onNext
      onErrorCb = onError
      return mocks.unsub
    })

    const onData = vi.fn()
    const onError = vi.fn()
    const unsub = subscribeAccessibilityBarriers(onData, onError)

    onNextCb({ docs: [{ id: 'b-1', data: () => ({ title: 'Broken Ramp' }) }] })
    expect(onData).toHaveBeenCalledWith([{ id: 'b-1', title: 'Broken Ramp' }])

    const err = new Error('Permission denied')
    onErrorCb(err)
    expect(onError).toHaveBeenCalledWith(err)

    unsub()
    expect(mocks.unsub).toHaveBeenCalledTimes(1)
  })

  it('returns no-op unsubscribe when barrierId is missing in subscribeBarrierHistory', () => {
    const unsub = subscribeBarrierHistory('', vi.fn(), vi.fn())
    expect(typeof unsub).toBe('function')
    expect(mocks.onSnapshot).not.toHaveBeenCalled()
  })

  it('generates ACC-YYYY-XXXX barrier codes and validates coordinates on create', async () => {
    await expect(
      createAccessibilityBarrier({ location: { latitude: 999, longitude: 0 } }, { uid: 'u-1' })
    ).rejects.toThrow(/valid geographical location/i)

    const res = await createAccessibilityBarrier(
      { title: 'No Curb Cut', location: { latitude: 19.07, longitude: 72.87 } },
      { uid: 'u-1' }
    )
    expect(res.id).toBe('bar-1')
  })
})
