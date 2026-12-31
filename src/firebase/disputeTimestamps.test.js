// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { disputeComplaintResolution, reviewComplaintDispute } from './complaintLifecycle'

const state = vi.hoisted(() => ({ complaint: null, update: null }))

vi.mock('./services', () => ({ db: {} }))

vi.mock('firebase/firestore', () => ({
  doc: (...args) => (args.length === 1 ? `${args[0]}/new` : args.slice(1).join('/')),
  collection: (_db, path) => path,
  serverTimestamp: () => 'SERVER_TIMESTAMP',
  Timestamp: { now: () => 'CLIENT_TIMESTAMP' },
  runTransaction: async (_db, callback) =>
    callback({
      get: async () => ({ exists: () => true, data: () => state.complaint }),
      update: (ref, changes) => {
        if (ref.startsWith('issues/')) state.update = changes
      },
      set: () => {},
    }),
}))

vi.mock('./notifications', () => ({ addNotificationToBatch: () => {} }))

describe('dispute records inside appealHistory (Issue #922)', () => {
  beforeEach(() => {
    state.update = null
  })

  it('uses a concrete timestamp when a citizen disputes', async () => {
    state.complaint = { status: 'Pending Verification', reportedBy: 'c1' }

    await disputeComplaintResolution('i1', { reason: 'OTHER', explanation: 'Still broken' }, { uid: 'c1' })

    expect(state.update.appealHistory).toHaveLength(1)
    expect(state.update.appealHistory[0].disputedAt).toBe('CLIENT_TIMESTAMP')
    expect(state.update.dispute).toEqual(state.update.appealHistory[0])
    expect(state.update.disputedAt).toBe('SERVER_TIMESTAMP')
  })

  it('uses a concrete timestamp when an admin reviews', async () => {
    state.complaint = {
      status: 'Disputed',
      dispute: { appealId: 'a1' },
      appealHistory: [{ appealId: 'a1', appealStage: 1 }],
    }

    await reviewComplaintDispute(
      'i1',
      { outcome: 'REJECT_DISPUTE', remarks: 'Checked' },
      { uid: 'admin-1', role: 'admin' }
    )

    expect(state.update.appealHistory[0].review.reviewedAt).toBe('CLIENT_TIMESTAMP')
    expect(state.update.updatedAt).toBe('SERVER_TIMESTAMP')
  })
})
