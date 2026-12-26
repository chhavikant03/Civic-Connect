/**
 * Server-side effects of an issue change that clients are not allowed to write (Issue #620):
 * public counters, officer workload after citizen actions, and the reopened-ticket notice.
 */

import { onDocumentUpdated } from 'firebase-functions/v2/firestore'
import { getApps, initializeApp } from 'firebase-admin/app'
import { FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore'

const STATUS_FIELDS = {
  Pending: 'pendingCount',
  Reopened: 'pendingCount',
  'In Progress': 'inProgressCount',
  'Pending Verification': 'inProgressCount',
  Disputed: 'inProgressCount',
  Resolved: 'resolvedCount',
  Rejected: 'rejectedCount',
  'Merged - Duplicate': 'mergedCount',
}
const TERMINAL_STATUSES = ['Resolved', 'Rejected', 'Merged - Duplicate']
const WORKING_STATUSES = ['Pending', 'In Progress', 'Reopened']
const EVENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

// Must match sanitizeStatKey in src/firebase/globalStats.js, which counts new complaints.
const statKey = (value) => String(value).trim().replace(/[.~*/[\]]/g, '_')

function resolvedOnTime(issue) {
  const deadline = issue.slaDeadline?.toMillis?.()
  const resolvedAt = (issue.resolvedAt ?? issue.updatedAt)?.toMillis?.()
  return !deadline || !resolvedAt || resolvedAt <= deadline
}

/** Everything one issue adds to `stats/global`, as [path, amount] pairs. */
function contribution(issue) {
  const counts = []
  if (STATUS_FIELDS[issue.status]) counts.push([STATUS_FIELDS[issue.status]])
  if (!TERMINAL_STATUSES.includes(issue.status)) counts.push(['activeCount'])
  if (issue.category) counts.push(['categories', statKey(issue.category)])
  if (issue.department) {
    const department = ['departments', statKey(issue.department)]
    counts.push([...department, 'total'])
    if (issue.status === 'Resolved') {
      counts.push([...department, 'resolved'])
      if (resolvedOnTime(issue)) counts.push([...department, 'slaOnTime'])
    }
  }
  return counts
}

/** Returns the counter changes as a nested object of numbers, or null when nothing changed. */
export function getStatsDelta(before, after) {
  const totals = new Map()
  const add = (issue, amount) => {
    for (const path of contribution(issue)) {
      const key = JSON.stringify(path)
      totals.set(key, (totals.get(key) || 0) + amount)
    }
  }
  add(before, -1)
  add(after, 1)

  const delta = {}
  for (const [key, amount] of totals) {
    if (amount === 0) continue
    const path = JSON.parse(key)
    const field = path.pop()
    let target = delta
    for (const part of path) target = target[part] ??= {}
    target[field] = amount
  }
  return Object.keys(delta).length > 0 ? delta : null
}

const toIncrements = (delta) =>
  Object.fromEntries(
    Object.entries(delta).map(([key, value]) => [
      key,
      typeof value === 'number' ? FieldValue.increment(value) : toIncrements(value),
    ])
  )

/**
 * How the officer's workload must change. `workloadReleased` records whether the
 * complaint is already off the officer's count, so work done by the client is not repeated.
 */
function getWorkloadChange(before, after, current) {
  const wasTerminal = TERMINAL_STATUSES.includes(before.status)
  const isTerminal = TERMINAL_STATUSES.includes(after.status)
  if (!wasTerminal && isTerminal) {
    return TERMINAL_STATUSES.includes(current.status) && current.workloadReleased !== true ? -1 : 0
  }
  if (wasTerminal && !isTerminal) {
    return WORKING_STATUSES.includes(current.status) && current.workloadReleased !== false ? 1 : 0
  }
  return 0
}

export async function handleIssueStatusEffects(event, db) {
  const { issueId } = event.params
  const before = event.data?.before?.data() || {}
  const after = event.data?.after?.data() || {}
  const statusChanged = before.status !== after.status
  const delta = getStatsDelta(before, after)
  if (!statusChanged && !delta) return { skipped: true }

  const issueRef = db.doc(`issues/${issueId}`)
  const processedRef = db.doc(`processedEvents/${event.id}`)

  return db.runTransaction(async (transaction) => {
    // Events can be delivered more than once.
    if ((await transaction.get(processedRef)).exists) return { skipped: true }

    const current = statusChanged ? (await transaction.get(issueRef)).data() : null
    const officerId = current?.assignedOfficerId || current?.assignedWorker?.officerId
    const workloadChange = officerId ? getWorkloadChange(before, after, current) : 0
    const officerRef = workloadChange ? db.doc(`officers/${officerId}`) : null
    const officer = officerRef ? (await transaction.get(officerRef)).data() : null

    transaction.set(processedRef, {
      processedAt: FieldValue.serverTimestamp(),
      expiresAt: Timestamp.fromMillis(Date.now() + EVENT_RETENTION_MS),
    })
    if (delta) {
      transaction.set(
        db.doc('stats/global'),
        { ...toIncrements(delta), updatedAt: FieldValue.serverTimestamp() },
        { merge: true }
      )
    }
    if (workloadChange) {
      transaction.update(issueRef, { workloadReleased: workloadChange < 0 })
    }
    if (officer) {
      const active = Math.max(0, (officer.activeComplaints ?? officer.activeCount ?? 0) + workloadChange)
      transaction.update(officerRef, { activeComplaints: active, activeCount: active })
    }
    if (before.status === 'Resolved' && after.status === 'Reopened') {
      const displayId = after.complaintId || issueId
      transaction.set(db.collection('notifications').doc(), {
        recipientUid: null,
        recipientRole: 'department_lead',
        senderUid: 'system',
        issueId: displayId,
        type: 'sla_escalation',
        priority: 'urgent',
        title: `Escalated Reopened Ticket (${displayId})`,
        message: `Resolved ticket "${after.title || displayId}" (${after.department || after.category || 'General'}) was reopened and auto-escalated to senior department leads.`,
        read: false,
        createdAt: FieldValue.serverTimestamp(),
      })
    }
    return { skipped: false, workloadChange }
  })
}

export const onIssueStatusEffects = onDocumentUpdated('issues/{issueId}', async (event) => {
  const app = getApps().find(({ name }) => name === '[DEFAULT]') ?? initializeApp()
  return handleIssueStatusEffects(event, getFirestore(app))
})
