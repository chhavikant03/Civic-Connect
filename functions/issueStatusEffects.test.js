import { describe, expect, it, vi } from 'vitest'
import { getStatsDelta, handleIssueStatusEffects } from './issueStatusEffects.js'

vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentUpdated: (_path, handler) => handler }))
vi.mock('firebase-admin/app', () => ({ getApps: vi.fn(), initializeApp: vi.fn() }))
vi.mock('firebase-admin/firestore', () => ({
  getFirestore: vi.fn(),
  FieldValue: { increment: (by) => ({ by }), serverTimestamp: () => 'now' },
  Timestamp: { fromMillis: (ms) => ({ toMillis: () => ms }) },
}))

const at = (ms) => ({ toMillis: () => ms })
const officer = { activeComplaints: 2, activeCount: 2 }
const issue = { category: 'Water', department: 'Water Board', assignedOfficerId: 'o1' }

function merge(target = {}, changes) {
  const result = { ...target }
  for (const [key, value] of Object.entries(changes)) {
    if (value && typeof value === 'object' && 'by' in value) result[key] = (result[key] || 0) + value.by
    else if (value && typeof value === 'object' && !value.toMillis) result[key] = merge(result[key], value)
    else result[key] = value
  }
  return result
}

function createDb(docs) {
  let nextId = 0
  const ref = (path) => ({ path })
  return {
    docs,
    doc: ref,
    collection: (name) => ({ doc: () => ref(`${name}/${++nextId}`) }),
    runTransaction: (run) =>
      run({
        get: async ({ path }) => ({ exists: path in docs, data: () => docs[path] }),
        set: ({ path }, data, options) => {
          docs[path] = options?.merge ? merge(docs[path], data) : data
        },
        update: ({ path }, data) => {
          docs[path] = { ...docs[path], ...data }
        },
      }),
  }
}

const eventFor = (before, after, id = 'event-1') => ({
  id,
  params: { issueId: 'i1' },
  data: { before: { data: () => before }, after: { data: () => after } },
})

describe('getStatsDelta', () => {
  it('moves one complaint between status counters', () => {
    expect(getStatsDelta({ status: 'Pending' }, { status: 'In Progress' })).toEqual({
      pendingCount: -1,
      inProgressCount: 1,
    })
  })

  it('returns null when nothing that is counted changed', () => {
    expect(getStatsDelta({ status: 'Pending', title: 'a' }, { status: 'Pending', title: 'b' })).toBeNull()
    expect(getStatsDelta({ status: 'In Progress' }, { status: 'Pending Verification' })).toBeNull()
  })

  it('moves the department and category totals', () => {
    expect(
      getStatsDelta(
        { status: 'Pending', category: 'A', department: '' },
        { status: 'Pending', category: 'B.C', department: 'Roads' }
      )
    ).toEqual({ categories: { A: -1, B_C: 1 }, departments: { Roads: { total: 1 } } })
  })

  it.each([
    ['on time', 100, { resolved: 1, slaOnTime: 1 }],
    ['late', 300, { resolved: 1 }],
  ])('counts a resolution that is %s', (_name, resolvedAt, department) => {
    const before = { status: 'In Progress', department: 'Roads', slaDeadline: at(200) }
    const after = { ...before, status: 'Resolved', resolvedAt: at(resolvedAt) }
    expect(getStatsDelta(before, after).departments).toEqual({ Roads: department })
  })

  it('undoes a resolution exactly when it is reopened', () => {
    const resolved = { ...issue, status: 'Resolved', slaDeadline: at(200), resolvedAt: at(100) }
    const added = getStatsDelta({ ...issue, status: 'Pending' }, resolved)
    const removed = getStatsDelta(resolved, { ...resolved, status: 'Reopened' })
    const negate = (value) =>
      typeof value === 'number' ? -value : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, negate(v)]))
    expect(removed).toEqual(negate(added))
  })
})

describe('handleIssueStatusEffects', () => {
  it('counts a repeated event only once', async () => {
    const before = { ...issue, status: 'Pending Verification', workloadReleased: true }
    const after = { ...before, status: 'Resolved' }
    const db = createDb({ 'issues/i1': after, 'officers/o1': officer, 'stats/global': { inProgressCount: 1, activeCount: 1 } })

    await handleIssueStatusEffects(eventFor(before, after), db)
    expect(await handleIssueStatusEffects(eventFor(before, after), db)).toEqual({ skipped: true })
    expect(db.docs['stats/global']).toMatchObject({ inProgressCount: 0, activeCount: 0, resolvedCount: 1 })
  })

  it('does nothing for changes that do not affect status or counters', async () => {
    const db = createDb({})
    const before = { ...issue, status: 'Pending' }
    expect(await handleIssueStatusEffects(eventFor(before, { ...before, upvotesCount: 3 }), db)).toEqual({ skipped: true })
    expect(db.docs).toEqual({})
  })

  it.each([
    ['restores the workload when reopened', 'Resolved', 'Reopened', true, 3, false],
    ['restores the workload for older complaints without the flag', 'Resolved', 'Reopened', undefined, 3, false],
    ['skips a reopen that dispatch already counted', 'Resolved', 'Reopened', false, 2, false],
    ['releases the workload when the client did not', 'Pending Verification', 'Resolved', false, 1, true],
    ['skips a release the client already did', 'In Progress', 'Rejected', true, 2, true],
  ])('%s', async (_name, from, to, released, active, releasedAfter) => {
    const after = { ...issue, status: to, workloadReleased: released }
    const db = createDb({ 'issues/i1': after, 'officers/o1': officer })
    await handleIssueStatusEffects(eventFor({ ...after, status: from }, after), db)
    expect(db.docs['officers/o1'].activeComplaints).toBe(active)
    expect(db.docs['issues/i1'].workloadReleased).toBe(releasedAfter)
  })

  it('does not restore the workload when the reopened complaint was already submitted again', async () => {
    const after = { ...issue, status: 'Reopened', workloadReleased: true }
    const db = createDb({ 'issues/i1': { ...after, status: 'Pending Verification' }, 'officers/o1': officer })
    await handleIssueStatusEffects(eventFor({ ...after, status: 'Resolved' }, after), db)
    expect(db.docs['officers/o1'].activeComplaints).toBe(2)
  })

  it('works without an officer document or a deleted issue', async () => {
    const before = { ...issue, status: 'Resolved' }
    const after = { ...issue, status: 'Reopened' }
    await handleIssueStatusEffects(eventFor(before, after), createDb({ 'issues/i1': after }))
    await handleIssueStatusEffects(eventFor(before, after), createDb({}))
  })

  it('tells department leads about a reopened ticket', async () => {
    const after = { ...issue, status: 'Reopened', complaintId: 'CMP-1', title: 'Leak' }
    const db = createDb({ 'issues/i1': after, 'officers/o1': officer })
    await handleIssueStatusEffects(eventFor({ ...after, status: 'Resolved' }, after), db)
    expect(db.docs['notifications/1']).toMatchObject({
      recipientRole: 'department_lead', issueId: 'CMP-1', type: 'sla_escalation', priority: 'urgent',
    })
  })
})
