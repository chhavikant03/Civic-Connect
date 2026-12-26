/**
 * Scheduled Preventive Maintenance & Recurring Infrastructure Audits
 * Runs daily at 06:00 to check due `maintenanceSchedules`, auto-create preventive
 * `issues` and `workOrders` tagged `type: 'preventive'`, and advance `nextRunAt`.
 */

import { onSchedule } from 'firebase-functions/v2/scheduler'
import { getApps, initializeApp } from 'firebase-admin/app'
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore'

function getAdminDb() {
  const app = getApps().find(({ name }) => name === '[DEFAULT]') ?? initializeApp()
  return getFirestore(app)
}

export async function runPreventiveMaintenanceSweep(
  nowDate = new Date(),
  db = getAdminDb()
) {
  const nowTimestamp = Timestamp.fromDate(nowDate)
  const schedulesSnap = await db
    .collection('maintenanceSchedules')
    .where('paused', '==', false)
    .where('nextRunAt', '<=', nowTimestamp)
    .get()

  let createdCount = 0

  for (const schedSnap of schedulesSnap.docs) {
    const schedule = schedSnap.data() || {}
    const intervalDays = Math.max(1, Number(schedule.cronIntervalDays) || 30)
    const nextRunDate = new Date(nowDate.getTime() + intervalDays * 86_400_000)

    const issueRef = db.collection('issues').doc()
    const workOrderRef = db.collection('workOrders').doc()
    const complaintId = `PRV-${nowDate.getFullYear()}-${issueRef.id.slice(0, 6).toUpperCase()}`
    const checklist = Array.isArray(schedule.checklistTemplate) ? schedule.checklistTemplate : []

    const batch = db.batch()
    batch.set(issueRef, {
      complaintId,
      title: `[Preventive] ${schedule.assetType || 'Asset'} Audit — ${schedule.wardId || 'WARD-01'}`,
      description:
        checklist.length > 0
          ? `Recurring preventive audit checklist:\n- ${checklist.join('\n- ')}`
          : `Recurring preventive audit for ${schedule.assetType || 'infrastructure asset'}.`,
      category: 'Other',
      department: schedule.department || 'General Municipal Operations',
      wardId: schedule.wardId || 'WARD-01',
      ward: schedule.wardId || 'WARD-01',
      address: `${schedule.wardId || 'WARD-01'} (${schedule.assetType || 'Asset'})`,
      status: 'Pending',
      priority: 'Medium',
      severity: 'Medium',
      type: 'preventive',
      source: 'preventive_schedule',
      scheduleId: schedSnap.id,
      checklistTemplate: checklist,
      workOrderId: workOrderRef.id,
      reportedBy: 'system:preventive-maintenance',
      upvotesCount: 0,
      upvoterUids: [],
      mergedTicketIds: [],
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    })

    batch.set(workOrderRef, {
      wardId: schedule.wardId || 'WARD-01',
      department: schedule.department || 'General Municipal Operations',
      assignedCrewId: '',
      assignedCrewName: '',
      ticketIds: [issueRef.id],
      type: 'preventive',
      scheduleId: schedSnap.id,
      checklistTemplate: checklist,
      status: 'Draft',
      scheduledDate: nowDate.toISOString().slice(0, 10),
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    })

    batch.update(schedSnap.ref, {
      lastRunAt: FieldValue.serverTimestamp(),
      nextRunAt: Timestamp.fromDate(nextRunDate),
      updatedAt: FieldValue.serverTimestamp(),
    })

    batch.set(db.collection('notifications').doc(), {
      recipientUid: null,
      recipientRole: 'admin',
      senderUid: 'system:preventive-maintenance',
      issueId: complaintId,
      type: 'preventive_maintenance_due',
      title: `Scheduled Preventive Audit Created (${schedule.wardId || 'WARD-01'})`,
      message: `${schedule.assetType || 'Asset'} preventive ticket ${complaintId} generated.`,
      read: false,
      createdAt: FieldValue.serverTimestamp(),
    })

    await batch.commit()
    createdCount += 1
  }

  return { success: true, processedSchedules: schedulesSnap.size, createdCount }
}

export const scheduledPreventiveMaintenance = onSchedule(
  'every day 06:00',
  async () => runPreventiveMaintenanceSweep(new Date())
)
