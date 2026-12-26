import crypto from 'node:crypto'
import { Router } from 'express'
import { getFirestore, FieldValue } from 'firebase-admin/firestore'
import '../admin.js'

export const telemetryRouter = Router()

const DEFAULT_COOLDOWN_MINUTES = 60

const SENSOR_TYPE_TO_CATEGORY: Record<string, { category: string; department: string }> = {
  streetlight: { category: 'Streetlight Issues', department: 'Electricity' },
  water_pressure: { category: 'Water Leakage', department: 'Water' },
  overflow_bin: { category: 'Garbage & Sanitation', department: 'Sanitation' },
  noise: { category: 'Noise Pollution', department: 'Public Safety' },
  traffic: { category: 'Traffic Issues', department: 'Public Safety' },
}

function timingSafeMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a)
  const bufB = Buffer.from(b)
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

function verifyTelemetryAuth(req: { headers: Record<string, unknown>; body: unknown }): boolean {
  const expectedKey = process.env.IOT_TELEMETRY_API_KEY || ''
  const hmacSecret = process.env.IOT_TELEMETRY_HMAC_SECRET || ''

  const providedKey = String(
    req.headers['x-telemetry-api-key'] ||
      String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  ).trim()

  if (expectedKey && providedKey && timingSafeMatch(providedKey, expectedKey)) {
    return true
  }

  const providedSig = String(req.headers['x-telemetry-signature'] || '').trim()
  if (hmacSecret && providedSig) {
    const computed = crypto
      .createHmac('sha256', hmacSecret)
      .update(JSON.stringify(req.body || {}))
      .digest('hex')
    if (timingSafeMatch(providedSig.toLowerCase(), computed.toLowerCase())) {
      return true
    }
  }

  return false
}

/**
 * POST /api/v1/telemetry/alerts
 * Authenticated IoT sensor anomaly ingestion endpoint with cooldown deduplication.
 */
telemetryRouter.post('/alerts', async (req, res, next) => {
  try {
    if (!verifyTelemetryAuth(req)) {
      res.status(401).json({
        success: false,
        error: 'unauthorized',
        message: 'Valid x-telemetry-api-key or HMAC x-telemetry-signature is required.',
      })
      return
    }

    const body = (req.body || {}) as Record<string, unknown>
    const sensorId = String(body.sensorId || '').trim()
    if (!sensorId) {
      res.status(400).json({
        success: false,
        error: 'invalid_payload',
        message: 'sensorId is required.',
      })
      return
    }

    const db = getFirestore()
    const nowMs = Date.now()
    const cooldownMinutes = Math.max(
      1,
      Number(body.cooldownMinutes ?? process.env.IOT_ALERT_COOLDOWN_MINUTES ?? DEFAULT_COOLDOWN_MINUTES)
    )
    const cooldownMs = cooldownMinutes * 60_000

    // Look up registered sensor metadata if available, falling back to payload coords/ward
    const sensorDoc = await db.collection('iotSensors').doc(sensorId).get()
    const sensorMeta = sensorDoc.exists ? (sensorDoc.data() || {}) : {}

    const latitude = Number(sensorMeta.latitude ?? body.latitude)
    const longitude = Number(sensorMeta.longitude ?? body.longitude)
    const wardId = String(sensorMeta.wardId || body.wardId || 'WARD-01')
    const wardName = String(sensorMeta.wardName || body.wardName || wardId)
    const sensorType = String(sensorMeta.sensorType || body.sensorType || 'streetlight').toLowerCase()
    const mapping = SENSOR_TYPE_TO_CATEGORY[sensorType] || {
      category: 'Streetlight Issues',
      department: 'Electricity',
    }

    const dedupRef = db.collection('sensorDeduplication').doc(sensorId)
    const dedupSnap = await dedupRef.get()
    if (dedupSnap.exists) {
      const prev = dedupSnap.data() || {}
      const lastAlertAtMs = Number(prev.lastAlertAtMs || 0)
      const elapsedMs = nowMs - lastAlertAtMs
      if (elapsedMs >= 0 && elapsedMs < cooldownMs) {
        res.status(202).json({
          success: true,
          deduplicated: true,
          sensorId,
          existingIssueId: prev.lastIssueId || null,
          cooldownRemainingMinutes: Math.ceil((cooldownMs - elapsedMs) / 60_000),
        })
        return
      }
    }

    const anomalyMessage = String(
      body.message || body.anomaly || `Automated anomaly detected by sensor ${sensorId}`
    ).trim()

    const issueRef = db.collection('issues').doc()
    const complaintId = `IOT-${new Date(nowMs).getFullYear()}-${issueRef.id.slice(0, 6).toUpperCase()}`

    const issuePayload = {
      complaintId,
      title: String(body.title || `[IoT Alert] ${mapping.category} — ${sensorId}`),
      description: anomalyMessage,
      category: mapping.category,
      department: mapping.department,
      address: String(sensorMeta.address || body.address || `Sensor ${sensorId} (${wardId})`),
      latitude: Number.isFinite(latitude) ? latitude : null,
      longitude: Number.isFinite(longitude) ? longitude : null,
      wardId,
      ward: wardId,
      wardName,
      status: 'Pending',
      priority: 'High',
      severity: 'High',
      source: 'iot_sensor',
      sensorId,
      sensorType,
      telemetryMetrics: body.metrics || null,
      reportedBy: 'system:iot-telemetry',
      upvotesCount: 0,
      upvoterUids: [],
      mergedTicketIds: [],
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }

    const batch = db.batch()
    batch.set(issueRef, issuePayload)
    batch.set(
      dedupRef,
      {
        sensorId,
        lastAlertAtMs: nowMs,
        lastIssueId: issueRef.id,
        cooldownMinutes,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    )
    batch.set(db.collection('notifications').doc(), {
      recipientUid: null,
      recipientRole: 'admin',
      senderUid: 'system:iot-telemetry',
      issueId: complaintId,
      type: 'iot_sensor_alert',
      priority: 'high',
      title: `IoT Sensor Anomaly (${sensorId})`,
      message: `${mapping.category} ticket ${complaintId} auto-created in ${wardId}.`,
      read: false,
      createdAt: FieldValue.serverTimestamp(),
    })

    await batch.commit()

    res.status(201).json({
      success: true,
      deduplicated: false,
      issueId: issueRef.id,
      complaintId,
      sensorId,
      wardId,
      priority: 'High',
      source: 'iot_sensor',
    })
  } catch (err) {
    next(err)
  }
})
