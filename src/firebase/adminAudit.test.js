import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  addDoc: vi.fn(),
  onSnapshot: vi.fn(),
}))

vi.mock('firebase/firestore', () => ({
  addDoc: mocks.addDoc,
  collection: vi.fn((_db, ...segs) => segs.join('/')),
  onSnapshot: mocks.onSnapshot,
  serverTimestamp: vi.fn(() => 'SERVER_TS'),
}))

vi.mock('./services', () => ({ db: {} }))

import { logAdminAudit, subscribeToAdminAudit } from './adminAudit'

describe('adminAudit input validation and payload integrity (Issue #961)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.addDoc.mockResolvedValue({ id: 'aud-1' })
  })

  it('rejects missing complaintId, actorId, or actionType without calling addDoc', async () => {
    await expect(logAdminAudit({ complaintId: '', actorId: 'a1', actionType: 'status' })).rejects.toThrow()
    await expect(logAdminAudit({ complaintId: 'c1', actorId: '', actionType: 'status' })).rejects.toThrow()
    await expect(logAdminAudit({ complaintId: 'c1', actorId: 'a1', actionType: '' })).rejects.toThrow()
    expect(mocks.addDoc).not.toHaveBeenCalled()
  })

  it('logs valid audit payload with actorRole=admin and handles missing complaintId in subscribe', async () => {
    await logAdminAudit({
      complaintId: 'c-1',
      actorId: 'adm-1',
      actionType: 'status_change',
      previousValue: 'Pending',
      newValue: 'Resolved',
      remarks: 'Verified',
    })

    expect(mocks.addDoc).toHaveBeenCalledWith(
      'issues/c-1/adminAudit',
      expect.objectContaining({
        complaintId: 'c-1',
        actorId: 'adm-1',
        actorRole: 'admin',
        actionType: 'status_change',
        previousValue: 'Pending',
        newValue: 'Resolved',
        remarks: 'Verified',
      })
    )

    const unsub = subscribeToAdminAudit('', vi.fn(), vi.fn())
    expect(typeof unsub).toBe('function')
    expect(mocks.onSnapshot).not.toHaveBeenCalled()
  })
})
