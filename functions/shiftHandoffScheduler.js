/**
 * Automated Shift-Handoff Digest Scheduler
 * Compiles unresolved "In Progress" tickets per ward at shift boundaries into
 * `shiftHandoffs` summary documents and notifies incoming supervisors.
 */

import { onSchedule } from 'firebase-functions/v2/scheduler'
import { getApps, initializeApp } from 'firebase-admin/app'
import { getFirestore, FieldValue } from 'firebase-admin/firestore'

function getAdminDb() {
  const app = getApps().find(({ name }) => name === '[DEFAULT]') ?? initializeApp()
  return getFirestore(app)
}

function getShiftLabel(date = new Date()) {
  const hour = date.getHours()
  if (hour >= 6 && hour < 14) return 'Morning Shift (06:00–14:00)'
  if (hour >= 14 && hour < 22) return 'Afternoon Shift (14:00–22:00)'
  return 'Night Shift (22:00–06:00)'
}

/**
 * Compiles unresolved "In Progress" tickets per ward into a concise `shiftHandoffs`
 * summary document and notifies incoming supervisors.
 */
export async function compileShiftHandoffDigest(
  nowDate = new Date(),
  db = getAdminDb()
) {
  const issuesSnap = await db
    .collection('issues')
    .where('status', '==', 'In Progress')
    .get()

  const wardBuckets = new Map()
  let totalUnresolvedInProgress = 0

  for (const docSnap of issuesSnap.docs) {
    const data = docSnap.data() || {}
    totalUnresolvedInProgress += 1

    const wardId = String(data.wardId || data.ward || 'WARD-UNASSIGNED')
    const wardName = String(data.wardName || wardId)

    if (!wardBuckets.has(wardId)) {
      wardBuckets.set(wardId, {
        wardId,
        wardName,
        totalInProgress: 0,
        highPriorityCount: 0,
        tickets: [],
      })
    }

    const bucket = wardBuckets.get(wardId)
    bucket.totalInProgress += 1
    const prio = String(data.priority || data.severity || 'Medium').toLowerCase()
    if (prio === 'high' || prio === 'urgent' || prio === 'critical') {
      bucket.highPriorityCount += 1
    }

    bucket.tickets.push({
      id: docSnap.id,
      complaintId: data.complaintId || docSnap.id,
      title: data.title || 'Civic Issue',
      category: data.category || 'General',
      priority: data.priority || data.severity || 'Medium',
      assignedOfficerId: data.assignedOfficerId || data.assignedOfficerUid || null,
      assignedOfficerName: data.assignedWorker?.name || null,
    })
  }

  const wards = Array.from(wardBuckets.values()).sort(
    (a, b) => b.totalInProgress - a.totalInProgress
  )
  const shiftLabel = getShiftLabel(nowDate)
  const summaryText =
    wards.length === 0
      ? `${shiftLabel}: 0 unresolved In Progress tickets.`
      : `${shiftLabel}: ${totalUnresolvedInProgress} unresolved In Progress ticket(s) across ${wards.length} ward(s).`

  const handoffPayload = {
    shiftLabel,
    shiftBoundaryAt: nowDate.toISOString(),
    totalUnresolvedInProgress,
    wardCount: wards.length,
    wards,
    summaryText,
    createdAt: FieldValue.serverTimestamp(),
  }

  const handoffRef = await db.collection('shiftHandoffs').add(handoffPayload)

  // Notify incoming supervisors (admin/supervisor roles + officers flagged as supervisors)
  const supervisorUids = new Set()
  try {
    const [supervisorUsersSnap, supervisorOfficersSnap] = await Promise.all([
      db.collection('users').where('role', 'in', ['admin', 'supervisor', 'department_lead']).get(),
      db.collection('officers').where('isSupervisor', '==', true).get(),
    ])
    supervisorUsersSnap?.docs?.forEach((d) => supervisorUids.add(d.id))
    supervisorOfficersSnap?.docs?.forEach((d) => supervisorUids.add(d.id))
  } catch (err) {
    console.warn('[ShiftHandoff] Supervisor lookup fallback to role notification:', err?.message || err)
  }

  const notificationPayloads = []
  if (supervisorUids.size > 0) {
    for (const uid of supervisorUids) {
      notificationPayloads.push({
        recipientUid: uid,
        recipientRole: 'admin',
        senderUid: 'system:shift-handoff',
        issueId: handoffRef.id,
        type: 'shift_handoff_digest',
        title: `Shift Handoff Digest — ${shiftLabel}`,
        message: summaryText,
        read: false,
        createdAt: FieldValue.serverTimestamp(),
      })
    }
  } else {
    notificationPayloads.push({
      recipientUid: null,
      recipientRole: 'admin',
      senderUid: 'system:shift-handoff',
      issueId: handoffRef.id,
      type: 'shift_handoff_digest',
      title: `Shift Handoff Digest — ${shiftLabel}`,
      message: summaryText,
      read: false,
      createdAt: FieldValue.serverTimestamp(),
    })
  }

  await Promise.allSettled(
    notificationPayloads.map((notif) => db.collection('notifications').add(notif))
  )

  return {
    success: true,
    handoffId: handoffRef.id,
    totalUnresolvedInProgress,
    wardCount: wards.length,
    notifiedSupervisors: notificationPayloads.length,
  }
}

export const generateShiftHandoffDigest = onSchedule(
  {
    schedule: '0 6,14,22 * * *',
    timeZone: 'Asia/Kolkata',
  },
  async () => {
    return compileShiftHandoffDigest(new Date())
  }
)
