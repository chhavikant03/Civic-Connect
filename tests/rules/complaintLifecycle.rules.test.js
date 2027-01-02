import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import {
  Timestamp,
  collection,
  doc,
  getDoc,
  getDocs,
  increment,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore'

// Runs the real app functions, so a write the rules do not allow fails here.
const client = vi.hoisted(() => ({ db: null }))
vi.mock('../../src/firebase/services', () => ({
  get db() {
    return client.db
  },
}))

import {
  acceptComplaintResolution,
  commitComplaintTransition,
  dispatchComplaintToOfficer,
  disputeComplaintResolution,
  reviewComplaintDispute,
  submitResolutionForVerification,
} from '../../src/firebase/complaintLifecycle'
import { GENESIS_AUDIT_HASH, verifyAuditChain } from '../../src/firebase/complaintEvents'

const RULES = readFileSync(
  fileURLToPath(new URL('../../firestore.rules', import.meta.url)),
  'utf8'
)
const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':')

const ISSUE = 'issue-1'
const ADMIN = { uid: 'admin-1', role: 'admin' }
const OFFICER = { uid: 'officer-1', role: 'officer' }
const CITIZEN = { uid: 'citizen-1', role: 'citizen' }
const PROOF = {
  resolutionNotes: 'Replaced the lamp',
  resolutionProof: {
    downloadUrl: 'https://storage.test/proof.jpg',
    path: 'complaint-resolution-proof/issue-1/proof.jpg',
  },
}
const fromNow = (ms) => Timestamp.fromMillis(Date.now() + ms)
const assigned = { assignedOfficerId: OFFICER.uid, assignedOfficerUid: OFFICER.uid }
const awaitingReview = () => ({
  ...assigned,
  status: 'Pending Verification',
  verificationDeadline: fromNow(86400000),
  workloadReleased: true,
})
const resolved = () => ({
  ...assigned,
  status: 'Resolved',
  resolvedAt: fromNow(-60000),
  workloadReleased: true,
})

let testEnv

const asUser = ({ uid, role }) => testEnv.authenticatedContext(uid, { role }).firestore()
const signIn = (user) => {
  client.db = asUser(user)
}

async function seed(issue) {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore()
    await setDoc(doc(db, 'issues', ISSUE), {
      complaintId: 'CMP-2026-0001',
      title: 'Broken streetlight',
      description: 'Dark at night',
      category: 'Streetlight Issues',
      department: 'Electricity',
      reportedBy: CITIZEN.uid,
      upvoterUids: ['citizen-2'],
      ...issue,
    })
    await setDoc(doc(db, 'officers', OFFICER.uid), {
      name: 'Officer One',
      department: 'Electricity',
      active: true,
      activeComplaints: 1,
      activeCount: 1,
      maxCapacity: 5,
    })
    await setDoc(doc(db, 'stats', 'global'), { totalCount: 1, pendingCount: 1, activeCount: 1 })
  })
}

async function readState() {
  let state
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore()
    const [issue, events] = await Promise.all([
      getDoc(doc(db, 'issues', ISSUE)),
      getDocs(collection(db, 'issues', ISSUE, 'events')),
    ])
    state = { issue: issue.data(), events: events.docs.map((event) => event.data()) }
  })
  return state
}

const changeStatus = (user, from, changes) =>
  commitComplaintTransition(
    ISSUE,
    from,
    { ...changes, updatedAt: serverTimestamp() },
    () => ({
      recipientUid: user.role === 'admin' ? CITIZEN.uid : null,
      recipientRole: user.role === 'admin' ? 'citizen' : 'admin',
      senderUid: user.uid,
      issueId: 'CMP-2026-0001',
      type: 'status_update',
      title: 'Complaint Status Updated',
      message: 'Status changed',
    }),
    () => true,
    (current) => ({
      actorUid: user.uid,
      action: 'Status changed',
      previousStatus: current.status,
      newStatus: changes.status,
      remarks: 'Status changed',
    })
  )

const reopen = (user) =>
  changeStatus(user, 'Resolved', {
    status: 'Reopened',
    isEscalated: true,
    escalatedAt: serverTimestamp(),
    escalationReason: 'Reopened after resolution',
    reopenReason: 'Still dark',
    reopenedAt: serverTimestamp(),
  })

const accept = (user) =>
  acceptComplaintResolution(ISSUE, user, { rating: 4, comment: 'Works now' })
const dispute = (user) =>
  disputeComplaintResolution(ISSUE, { reason: 'OTHER', explanation: 'Still dark' }, user)

describe('Complaint lifecycle against the Firestore rules (Issue #620)', () => {
  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: 'demo-complaint-lifecycle',
      firestore: { rules: RULES, host, port: Number(port) },
    })
  })
  beforeEach(() => testEnv.clearFirestore())
  afterAll(() => testEnv?.cleanup())

  it.each([
    ['admin dispatches an officer', ADMIN, () => ({ status: 'Pending' }), 'In Progress',
      () => dispatchComplaintToOfficer(ISSUE, OFFICER.uid, ADMIN)],
    ['admin rejects', ADMIN, () => ({ status: 'Pending' }), 'Rejected',
      () => changeStatus(ADMIN, 'Pending', { status: 'Rejected', rejectionReason: 'Duplicate' })],
    ['admin starts work', ADMIN, () => ({ status: 'Pending' }), 'In Progress',
      () => changeStatus(ADMIN, 'Pending', { status: 'In Progress' })],
    ['admin upholds a dispute', ADMIN, () => ({ ...assigned, status: 'Disputed', workloadReleased: true }), 'In Progress',
      () => reviewComplaintDispute(ISSUE, { outcome: 'UPHOLD_DISPUTE', remarks: 'Redo' }, ADMIN)],
    ['admin rejects a dispute', ADMIN, () => ({ ...assigned, status: 'Disputed', workloadReleased: true }), 'Resolved',
      () => reviewComplaintDispute(ISSUE, { outcome: 'REJECT_DISPUTE', remarks: 'Fine' }, ADMIN)],
    ['officer submits proof', OFFICER, () => ({ ...assigned, status: 'In Progress' }), 'Pending Verification',
      () => submitResolutionForVerification(ISSUE, PROOF, OFFICER)],
    ['citizen accepts', CITIZEN, awaitingReview, 'Resolved', () => accept(CITIZEN)],
    ['citizen accepts before the workload is released', CITIZEN,
      () => ({ ...awaitingReview(), workloadReleased: false }), 'Resolved', () => accept(CITIZEN)],
    ['citizen disputes', CITIZEN, awaitingReview, 'Disputed', () => dispute(CITIZEN)],
    ['citizen disputes with a long explanation', CITIZEN, awaitingReview, 'Disputed',
      () => disputeComplaintResolution(ISSUE, { reason: 'OTHER', explanation: 'x'.repeat(2000) }, CITIZEN)],
    ['citizen reopens', CITIZEN, resolved, 'Reopened', () => reopen(CITIZEN)],
  ])('%s', async (_name, user, issue, nextStatus, action) => {
    await seed(issue())
    signIn(user)
    await action()

    const state = await readState()
    expect(state.issue.status).toBe(nextStatus)
    expect(state.issue.auditEventCount).toBe(1)
    expect((await verifyAuditChain(state.events, state.issue)).status).toBe('verified')
  })

  it('keeps one valid audit chain across the whole lifecycle', async () => {
    await seed({ status: 'Pending' })
    signIn(ADMIN)
    await dispatchComplaintToOfficer(ISSUE, OFFICER.uid, ADMIN)
    signIn(OFFICER)
    await submitResolutionForVerification(ISSUE, PROOF, OFFICER)
    signIn(CITIZEN)
    await accept(CITIZEN)
    await reopen(CITIZEN)

    const { issue, events } = await readState()
    const ordered = events.sort((a, b) => a.sequence - b.sequence)
    expect(await verifyAuditChain(ordered, issue)).toMatchObject({ status: 'verified', verifiedCount: 4 })
  })

  it('lets the reporter only append their own dispute to appealHistory (Issue #922)', async () => {
    const hash = 'b'.repeat(64)
    const disputeWith = (history) => {
      const db = asUser(CITIZEN)
      const record = { reason: 'OTHER', explanation: 'Still dark', disputedBy: CITIZEN.uid }
      const batch = writeBatch(db)
      batch.update(doc(db, 'issues', ISSUE), {
        status: 'Disputed',
        dispute: record,
        appealHistory: history(record),
        disputedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        auditEventCount: 1,
        auditChainHeadHash: hash,
      })
      batch.set(doc(db, 'issues', ISSUE, 'events', hash), {
        timestamp: serverTimestamp(),
        actorUid: CITIZEN.uid,
        action: 'Resolution disputed',
        previousStatus: 'Pending Verification',
        newStatus: 'Disputed',
        remarks: '',
        sequence: 1,
        prevHash: GENESIS_AUDIT_HASH,
        eventHash: hash,
      })
      return batch.commit()
    }
    const earlier = { appealId: 'old', appealStage: 1 }

    await seed({ ...awaitingReview(), appealHistory: [earlier] })
    await assertFails(disputeWith((record) => [record]))
    await assertFails(disputeWith((record) => [{ ...earlier, appealStage: 9 }, record]))
    await assertSucceeds(disputeWith((record) => [earlier, record]))
  })

  it('denies the same actions to the wrong role', async () => {
    const stranger = { uid: 'citizen-2', role: 'citizen' }
    const otherOfficer = { uid: 'officer-2', role: 'officer' }

    await seed({ ...assigned, status: 'Pending' })
    signIn(CITIZEN)
    await assertFails(changeStatus(CITIZEN, 'Pending', { status: 'Rejected' }))
    await assertFails(dispatchComplaintToOfficer(ISSUE, OFFICER.uid, { ...CITIZEN, role: 'admin' }))

    await seed({ ...assigned, status: 'In Progress' })
    signIn(otherOfficer)
    await assertFails(submitResolutionForVerification(ISSUE, PROOF, { ...otherOfficer, role: 'admin' }))

    // Posing as the reporter passes the app check, so only the rules can stop it.
    await seed(awaitingReview())
    signIn(stranger)
    await assertFails(accept(CITIZEN))
    await assertFails(dispute(CITIZEN))
    await seed(resolved())
    await assertFails(reopen(stranger))
  })

  describe('forged citizen writes', () => {
    const hash = 'a'.repeat(64)
    const acceptance = () => ({
      status: 'Resolved',
      acceptedBy: CITIZEN.uid,
      acceptedAt: serverTimestamp(),
      resolvedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
    const acceptWith = (extra, event = {}) => {
      const db = asUser(CITIZEN)
      const batch = writeBatch(db)
      batch.update(doc(db, 'issues', ISSUE), {
        ...acceptance(),
        auditEventCount: 1,
        auditChainHeadHash: hash,
        ...extra,
      })
      batch.set(doc(db, 'issues', ISSUE, 'events', hash), {
        timestamp: serverTimestamp(),
        actorUid: CITIZEN.uid,
        action: 'Resolution accepted',
        previousStatus: 'Pending Verification',
        newStatus: 'Resolved',
        remarks: '',
        sequence: 1,
        prevHash: GENESIS_AUDIT_HASH,
        eventHash: hash,
        ...event,
      })
      return batch.commit()
    }

    beforeEach(() => seed(awaitingReview()))

    it('accepts the untampered write used as the baseline', async () => {
      await acceptWith({})
    })

    it.each([
      ['a skipped event count', { auditEventCount: 5 }],
      ['a head hash without its event', { auditChainHeadHash: 'b'.repeat(64) }],
      ['a broken previous hash', {}, { prevHash: 'c'.repeat(64) }],
      ['a different event hash', {}, { eventHash: 'd'.repeat(64) }],
      ['an out of range rating', {
        resolutionFeedback: { rating: 99, submittedBy: CITIZEN.uid, submittedAt: serverTimestamp() },
      }],
      ['feedback in another name', {
        resolutionFeedback: { rating: 5, submittedBy: 'citizen-2', submittedAt: serverTimestamp() },
      }],
      ['a workload change', { workloadReleased: false }],
    ])('denies %s', async (_name, extra, event) => {
      await assertFails(acceptWith(extra, event))
    })

    it('denies audit values sent without an event', async () => {
      await assertFails(
        updateDoc(doc(asUser(CITIZEN), 'issues', ISSUE), {
          ...acceptance(),
          auditEventCount: 1,
          auditChainHeadHash: hash,
        })
      )
    })

    it('denies a custom escalation reason when reopening', async () => {
      await seed(resolved())
      await assertFails(
        updateDoc(doc(asUser(CITIZEN), 'issues', ISSUE), {
          status: 'Reopened',
          reopenReason: 'Still dark',
          reopenedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          isEscalated: true,
          escalatedAt: serverTimestamp(),
          escalationReason: 'Mayor said so',
        })
      )
    })
  })

  it('keeps the public counters and officer workload closed to clients', async () => {
    await seed({ status: 'Pending' })
    for (const user of [CITIZEN, OFFICER, ADMIN]) {
      await assertFails(updateDoc(doc(asUser(user), 'stats', 'global'), { resolvedCount: increment(1) }))
    }
    await assertFails(updateDoc(doc(asUser(CITIZEN), 'officers', OFFICER.uid), { activeComplaints: 0 }))
  })
})
