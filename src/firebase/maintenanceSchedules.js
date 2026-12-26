import {
  addDoc,
  collection,
  doc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  Timestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore'
import { db } from './services'
import { addNotificationToBatch } from './notifications'

export function subscribeMaintenanceSchedules(onData, onError, customDb = db) {
  const q = query(collection(customDb, 'maintenanceSchedules'), orderBy('nextRunAt', 'asc'))
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ id: d.id, ...d.data() })))
    },
    onError
  )
}

export async function createMaintenanceSchedule(
  {
    wardId = 'WARD-01',
    department = 'Sanitation',
    assetType = 'Storm Drain',
    cronIntervalDays = 30,
    nextRunAt = new Date(),
    checklistTemplate = [],
    actorUid = null,
  },
  customDb = db
) {
  const interval = Math.max(1, Number(cronIntervalDays) || 30)
  const nextDate = nextRunAt instanceof Date ? nextRunAt : new Date(nextRunAt)
  const safeNextDate = Number.isNaN(nextDate.getTime()) ? new Date() : nextDate

  const payload = {
    wardId,
    department,
    assetType: String(assetType || 'Municipal Asset').trim(),
    cronIntervalDays: interval,
    nextRunAt: Timestamp.fromDate(safeNextDate),
    checklistTemplate: Array.isArray(checklistTemplate)
      ? checklistTemplate.map((s) => String(s).trim()).filter(Boolean)
      : [],
    paused: false,
    lastRunAt: null,
    createdBy: actorUid || null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }

  const ref = await addDoc(collection(customDb, 'maintenanceSchedules'), payload)
  return { id: ref.id, ...payload }
}

export async function updateMaintenanceSchedule(scheduleId, updates = {}, customDb = db) {
  if (!scheduleId) throw new Error('scheduleId is required')
  const payload = { updatedAt: serverTimestamp() }

  if (updates.wardId !== undefined) payload.wardId = updates.wardId
  if (updates.department !== undefined) payload.department = updates.department
  if (updates.assetType !== undefined) payload.assetType = String(updates.assetType).trim()
  if (updates.cronIntervalDays !== undefined) {
    payload.cronIntervalDays = Math.max(1, Number(updates.cronIntervalDays) || 30)
  }
  if (updates.paused !== undefined) payload.paused = Boolean(updates.paused)
  if (updates.checklistTemplate !== undefined) {
    payload.checklistTemplate = Array.isArray(updates.checklistTemplate)
      ? updates.checklistTemplate.map((s) => String(s).trim()).filter(Boolean)
      : []
  }
  if (updates.nextRunAt !== undefined) {
    const d = updates.nextRunAt instanceof Date ? updates.nextRunAt : new Date(updates.nextRunAt)
    if (!Number.isNaN(d.getTime())) {
      payload.nextRunAt = Timestamp.fromDate(d)
    }
  }

  await updateDoc(doc(customDb, 'maintenanceSchedules', scheduleId), payload)
}

/**
 * Manually triggers a preventive inspection right now:
 * creates a preventive `issues` doc and `workOrders` doc tagged `type: 'preventive'`
 * and advances `nextRunAt` by `cronIntervalDays`.
 */
export async function triggerPreventiveInspectionNow(schedule, actorUid = null, customDb = db) {
  if (!schedule?.id) throw new Error('Valid schedule is required')

  const batch = writeBatch(customDb)
  const now = new Date()
  const intervalDays = Math.max(1, Number(schedule.cronIntervalDays) || 30)
  const nextRunDate = new Date(now.getTime() + intervalDays * 86_400_000)

  const issueRef = doc(collection(customDb, 'issues'))
  const workOrderRef = doc(collection(customDb, 'workOrders'))
  const scheduleRef = doc(customDb, 'maintenanceSchedules', schedule.id)

  const complaintId = `PRV-${now.getFullYear()}-${issueRef.id.slice(0, 6).toUpperCase()}`
  const checklist = Array.isArray(schedule.checklistTemplate) ? schedule.checklistTemplate : []

  batch.set(issueRef, {
    complaintId,
    title: `[Preventive] ${schedule.assetType} Inspection — ${schedule.wardId}`,
    description:
      checklist.length > 0
        ? `Scheduled preventive maintenance checklist:\n- ${checklist.join('\n- ')}`
        : `Scheduled preventive inspection for ${schedule.assetType}.`,
    category: 'Other',
    department: schedule.department || 'General Municipal Operations',
    wardId: schedule.wardId || 'WARD-01',
    ward: schedule.wardId || 'WARD-01',
    address: `${schedule.wardId} (${schedule.assetType})`,
    status: 'Pending',
    priority: 'Medium',
    severity: 'Medium',
    type: 'preventive',
    source: 'preventive_schedule',
    scheduleId: schedule.id,
    checklistTemplate: checklist,
    workOrderId: workOrderRef.id,
    reportedBy: actorUid || 'system:preventive-maintenance',
    upvotesCount: 0,
    upvoterUids: [],
    mergedTicketIds: [],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  })

  batch.set(workOrderRef, {
    wardId: schedule.wardId || 'WARD-01',
    department: schedule.department || 'General Municipal Operations',
    assignedCrewId: '',
    assignedCrewName: '',
    ticketIds: [issueRef.id],
    stops: [
      {
        issueId: issueRef.id,
        complaintId,
        title: `[Preventive] ${schedule.assetType} Inspection`,
        priority: 'Medium',
        order: 1,
        status: 'Pending',
        checked: false,
      },
    ],
    type: 'preventive',
    scheduleId: schedule.id,
    checklistTemplate: checklist,
    status: 'Draft',
    scheduledDate: now.toISOString().slice(0, 10),
    createdBy: actorUid || null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  })

  batch.update(scheduleRef, {
    lastRunAt: serverTimestamp(),
    nextRunAt: Timestamp.fromDate(nextRunDate),
    updatedAt: serverTimestamp(),
  })

  addNotificationToBatch(
    batch,
    {
      recipientRole: 'admin',
      senderUid: actorUid || 'system:preventive-maintenance',
      issueId: complaintId,
      type: 'preventive_maintenance_due',
      title: `Preventive Audit Triggered (${schedule.wardId})`,
      message: `${schedule.assetType} preventive inspection (${complaintId}) created.`,
    },
    customDb
  )

  await batch.commit()
  return { issueId: issueRef.id, complaintId, workOrderId: workOrderRef.id, nextRunAt: nextRunDate }
}
