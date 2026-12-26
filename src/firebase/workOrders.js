import {
  collection,
  doc,
  updateDoc,
  onSnapshot,
  query,
  where,
  orderBy,
  limit,
  runTransaction,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore'
import { db } from './services'
import { buildComplaintEvent } from './complaintEvents'
import { addNotificationToBatch } from './notifications'

export const DEFAULT_WORK_ORDER_LIMIT = 50
export const DISPATCHABLE_ISSUE_STATUSES = Object.freeze(['Pending', 'Reopened'])

export const WORK_ORDER_STATUSES = Object.freeze([
  'Draft',
  'Dispatched',
  'In Progress',
  'Completed',
])

export const FIELD_PROGRESS_STATES = Object.freeze([
  'En Route',
  'On-Site',
  'Work In Progress',
])

function normalizeTicketIds(ticketIds) {
  if (!Array.isArray(ticketIds)) return []
  return [...new Set(ticketIds.map((id) => String(id || '').trim()).filter(Boolean))]
}

/**
 * Atomically creates and optionally dispatches a Work Order document in Firestore `workOrders`.
 * When `assignedCrewId` and `ticketIds` are supplied, every ticket is validated inside a
 * single Firestore transaction before any write occurs, preventing partial dispatch state.
 * Audit events (`issues/{issueId}/events`) and officer/citizen notifications are committed atomically.
 */
export async function createWorkOrder(workOrderData = {}, actorUid = null, customDb = db) {
  const uniqueTicketIds = normalizeTicketIds(workOrderData.ticketIds)
  const assignedCrewId = String(workOrderData.assignedCrewId || '').trim()
  const shouldDispatch = Boolean(assignedCrewId && uniqueTicketIds.length > 0)

  const payload = {
    wardId: workOrderData.wardId || 'WARD-01',
    wardName: workOrderData.wardName || workOrderData.wardId || 'Ward',
    department: workOrderData.department || 'General Municipal Operations',
    assignedCrewId,
    assignedCrewName: workOrderData.assignedCrewName || '',
    ticketIds: uniqueTicketIds,
    stops: Array.isArray(workOrderData.stops) ? workOrderData.stops : [],
    status: assignedCrewId ? 'Dispatched' : (workOrderData.status || 'Draft'),
    fieldProgressStatus: workOrderData.fieldProgressStatus || 'En Route',
    scheduledDate: workOrderData.scheduledDate || new Date().toISOString().slice(0, 10),
    createdBy: actorUid || null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }

  const workOrderRef = doc(collection(customDb, 'workOrders'))

  if (!shouldDispatch) {
    await runTransaction(customDb, async (transaction) => {
      transaction.set(workOrderRef, payload)
    })
    return { id: workOrderRef.id, ...payload }
  }

  const result = await runTransaction(customDb, async (transaction) => {
    const issueRefs = uniqueTicketIds.map((issueId) => doc(customDb, 'issues', issueId))
    // Firestore requires all reads to complete before staging any writes.
    const snapshots = await Promise.all(issueRefs.map((ref) => transaction.get(ref)))

    const conflicts = []
    const validIssues = []

    for (let i = 0; i < uniqueTicketIds.length; i++) {
      const issueId = uniqueTicketIds[i]
      const snap = snapshots[i]
      if (!snap.exists()) {
        conflicts.push({ issueId, reason: 'missing' })
        continue
      }
      const data = snap.data() || {}
      const status = String(data.status || 'Pending')
      if (!DISPATCHABLE_ISSUE_STATUSES.includes(status)) {
        conflicts.push({ issueId, reason: `invalid_status:${status}` })
        continue
      }
      validIssues.push({ issueId, ref: issueRefs[i], data, previousStatus: status })
    }

    if (conflicts.length > 0) {
      const detail = conflicts.map((c) => `${c.issueId} (${c.reason})`).join(', ')
      const error = new Error(`Cannot atomically dispatch work order due to ticket conflicts: ${detail}`)
      error.code = 'WORK_ORDER_DISPATCH_CONFLICT'
      error.conflicts = conflicts
      throw error
    }

    const now = serverTimestamp()
    transaction.set(workOrderRef, payload)

    for (const item of validIssues) {
      transaction.update(item.ref, {
        assignedOfficerId: assignedCrewId,
        assignedOfficerUid: assignedCrewId,
        workOrderId: workOrderRef.id,
        department: payload.department,
        status: 'In Progress',
        updatedAt: now,
      })

      const eventRef = doc(collection(customDb, `issues/${item.issueId}/events`))
      transaction.set(
        eventRef,
        buildComplaintEvent({
          actorUid: actorUid || 'admin',
          action: 'Dispatched via Work Order',
          previousStatus: item.previousStatus,
          newStatus: 'In Progress',
          remarks: `Assigned to crew ${payload.assignedCrewName || assignedCrewId} under Work Order ${workOrderRef.id}.`,
        })
      )

      if (item.data.reportedBy) {
        addNotificationToBatch(
          transaction,
          {
            recipientUid: item.data.reportedBy,
            recipientRole: 'citizen',
            senderUid: actorUid || 'admin',
            issueId: item.data.complaintId || item.issueId,
            type: 'status_update',
            title: 'Field Crew Dispatched',
            message: `Your complaint has been dispatched to ${payload.department} (Work Order ${workOrderRef.id}).`,
          },
          customDb
        )
      }
    }

    addNotificationToBatch(
      transaction,
      {
        recipientUid: assignedCrewId,
        recipientRole: 'officer',
        senderUid: actorUid || 'admin',
        issueId: workOrderRef.id,
        type: 'work_order_dispatched',
        title: 'New Work Order Assigned',
        message: `You have been assigned Work Order ${workOrderRef.id} with ${validIssues.length} ticket(s).`,
      },
      customDb
    )

    return { dispatchedCount: validIssues.length }
  })

  return { id: workOrderRef.id, ...payload, dispatchedCount: result.dispatchedCount }
}

/**
 * Subscribes to work orders ordered by creation time descending, bounded by `pageLimit`.
 */
export function subscribeWorkOrders(
  onData,
  onError,
  customDb = db,
  { pageLimit = DEFAULT_WORK_ORDER_LIMIT } = {}
) {
  const safeLimit = Math.max(1, Math.min(200, Number(pageLimit) || DEFAULT_WORK_ORDER_LIMIT))
  const q = query(collection(customDb, 'workOrders'), orderBy('createdAt', 'desc'), limit(safeLimit))
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ id: d.id, ...d.data() })))
    },
    onError
  )
}

/**
 * Subscribes to work orders assigned to a specific field officer/crew, bounded by `pageLimit`.
 */
export function subscribeOfficerWorkOrders(
  crewId,
  onData,
  onError,
  customDb = db,
  { pageLimit = DEFAULT_WORK_ORDER_LIMIT } = {}
) {
  if (!crewId) {
    onData([])
    return () => {}
  }
  const safeLimit = Math.max(1, Math.min(200, Number(pageLimit) || DEFAULT_WORK_ORDER_LIMIT))
  const q = query(
    collection(customDb, 'workOrders'),
    where('assignedCrewId', '==', crewId),
    limit(safeLimit)
  )
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      items.sort((a, b) => {
        const tA = a.createdAt?.toMillis?.() || 0
        const tB = b.createdAt?.toMillis?.() || 0
        return tB - tA
      })
      onData(items)
    },
    onError
  )
}

/**
 * Subscribes to a single work order document by ID.
 */
export function subscribeWorkOrderById(workOrderId, onData, onError, customDb = db) {
  if (!workOrderId) return () => {}
  return onSnapshot(
    doc(customDb, 'workOrders', workOrderId),
    (snap) => {
      onData(snap.exists() ? { id: snap.id, ...snap.data() } : null)
    },
    onError
  )
}

/**
 * One-tap field officer status toggle ("En Route", "On-Site", "Work In Progress")
 * and checklist persistence.
 */
export async function updateWorkOrderFieldStatus(workOrderId, updates = {}, customDb = db) {
  if (!workOrderId) throw new Error('workOrderId is required')
  const ref = doc(customDb, 'workOrders', workOrderId)

  const payload = {
    updatedAt: serverTimestamp(),
  }

  if (updates.fieldProgressStatus) {
    payload.fieldProgressStatus = updates.fieldProgressStatus
    if (
      updates.fieldProgressStatus === 'On-Site' ||
      updates.fieldProgressStatus === 'Work In Progress'
    ) {
      payload.status = 'In Progress'
    }
  }
  if (updates.status) payload.status = updates.status
  if (Array.isArray(updates.stops)) payload.stops = updates.stops

  await updateDoc(ref, payload)
}

/**
 * Batch-completes a work order: uploads/attaches resolution proof photo and
 * marks all selected clustered tickets as Resolved (or Pending Verification) in a single atomic batch.
 */
export async function completeWorkOrderBatch({
  workOrderId,
  ticketIds = [],
  officerUser,
  resolutionNotes = '',
  resolutionProof = null,
  workOrderStops = [],
}, customDb = db) {
  if (!workOrderId) throw new Error('workOrderId is required')
  if (!Array.isArray(ticketIds) || ticketIds.length === 0) {
    throw new Error('Select at least one ticket to resolve in batch')
  }
  if (!resolutionProof?.downloadUrl) {
    throw new Error('A resolution proof photo is required before completing the work order')
  }

  const batch = writeBatch(customDb)
  const now = serverTimestamp()
  const cleanNotes = String(resolutionNotes || '').trim() || 'Resolved via batch work order completion.'

  for (const issueId of ticketIds) {
    const issueRef = doc(customDb, 'issues', issueId)
    batch.update(issueRef, {
      status: 'Resolved',
      resolutionNotes: cleanNotes,
      resolutionProof: {
        ...resolutionProof,
        uploadedBy: officerUser?.uid || 'officer',
      },
      resolutionPhotos: [resolutionProof.downloadUrl],
      resolvedBy: officerUser?.uid || 'officer',
      resolvedAt: now,
      updatedAt: now,
      workOrderId,
    })

    const eventRef = doc(collection(customDb, `issues/${issueId}/events`))
    batch.set(
      eventRef,
      buildComplaintEvent({
        actorUid: officerUser?.uid || 'officer',
        action: 'Resolved via Work Order batch completion',
        previousStatus: 'In Progress',
        newStatus: 'Resolved',
        remarks: cleanNotes,
      })
    )
  }

  const workOrderRef = doc(customDb, 'workOrders', workOrderId)
  batch.update(workOrderRef, {
    status: 'Completed',
    fieldProgressStatus: 'Completed',
    resolutionNotes: cleanNotes,
    resolutionProof,
    completedBy: officerUser?.uid || 'officer',
    completedAt: now,
    updatedAt: now,
    stops: workOrderStops.map((s) =>
      ticketIds.includes(s.issueId) ? { ...s, status: 'Resolved', checked: true } : s
    ),
  })

  addNotificationToBatch(
    batch,
    {
      recipientRole: 'admin',
      senderUid: officerUser?.uid || 'officer',
      issueId: workOrderId,
      type: 'work_order_completed',
      title: 'Work Order Completed',
      message: `Work Order completed with ${ticketIds.length} ticket(s) resolved.`,
    },
    customDb
  )

  await batch.commit()
  return { success: true, resolvedCount: ticketIds.length }
}
