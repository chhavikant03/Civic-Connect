// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { dispatchComplaintToOfficer } from './complaintLifecycle'

const state = vi.hoisted(() => ({ docs: {}, updates: {} }))

vi.mock('./services', () => ({ db: {} }))

vi.mock('firebase/firestore', () => ({
  doc: (...args) => (args.length === 1 ? `${args[0]}/new` : args.slice(1).join('/')),
  collection: (_db, path) => path,
  serverTimestamp: () => 'SERVER_TIMESTAMP',
  Timestamp: {},
  runTransaction: async (_db, callback) =>
    callback({
      get: async (ref) => ({
        exists: () => Boolean(state.docs[ref]),
        data: () => state.docs[ref],
      }),
      update: (ref, changes) => {
        state.updates[ref] = changes
      },
      set: () => {},
    }),
}))

vi.mock('./notifications', () => ({ addNotificationToBatch: () => {} }))

const admin = { uid: 'admin-1', role: 'admin' }

describe('dispatchComplaintToOfficer (Issue #921)', () => {
  beforeEach(() => {
    state.updates = {}
    state.docs = {
      'officers/o1': { name: 'Asha', active: true, activeComplaints: 0 },
    }
  })

  it('dispatches a new complaint without creating appeal history', async () => {
    state.docs['issues/c1'] = { status: 'Pending' }

    await expect(dispatchComplaintToOfficer('c1', 'o1', admin)).resolves.toMatchObject({
      success: true,
    })

    expect(state.updates['issues/c1']).toMatchObject({
      status: 'In Progress',
      assignedOfficerId: 'o1',
    })
    expect(state.updates['issues/c1']).not.toHaveProperty('appealHistory')
    expect(state.updates['officers/o1'].activeComplaints).toBe(1)
  })

  it('leaves existing appeal history untouched when dispatching a reopened complaint', async () => {
    state.docs['issues/c2'] = {
      status: 'Reopened',
      appealHistory: [{ appealId: 'a1', appealStage: 1 }],
    }

    await dispatchComplaintToOfficer('c2', 'o1', admin)

    expect(state.updates['issues/c2']).not.toHaveProperty('appealHistory')
  })
})
