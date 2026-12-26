import crypto from 'node:crypto'
import { Router } from 'express'
import { getFirestore, FieldValue } from 'firebase-admin/firestore'
import '../admin.js'

export const messagingRouter = Router()

const CATEGORY_MENU: Record<string, string> = {
  '1': 'Potholes & Road Damage',
  roads: 'Potholes & Road Damage',
  pothole: 'Potholes & Road Damage',
  '2': 'Water Leakage',
  water: 'Water Leakage',
  '3': 'Garbage & Sanitation',
  sanitation: 'Garbage & Sanitation',
  garbage: 'Garbage & Sanitation',
  '4': 'Streetlight Issues',
  electricity: 'Streetlight Issues',
  streetlight: 'Streetlight Issues',
  '5': 'Illegal Construction',
  '6': 'Traffic Issues',
  traffic: 'Traffic Issues',
  '7': 'Noise Pollution',
  noise: 'Noise Pollution',
  '8': 'Other',
  other: 'Other',
}

function hashPhone(phone: string): string {
  return crypto.createHash('sha256').update(phone.trim()).digest('hex').slice(0, 32)
}

function parseInboundMessage(body: Record<string, unknown>) {
  // 1. Meta WhatsApp Cloud API webhook payload
  const entry = Array.isArray(body.entry) ? (body.entry[0] as Record<string, unknown>) : null
  const changes = entry && Array.isArray(entry.changes) ? (entry.changes[0] as Record<string, unknown>) : null
  const value = changes?.value as Record<string, unknown> | undefined
  const metaMsg = value && Array.isArray(value.messages) ? (value.messages[0] as Record<string, unknown>) : null

  if (metaMsg) {
    const from = String(metaMsg.from || '')
    const textBody = String((metaMsg.text as Record<string, unknown>)?.body || '')
    const imageObj = metaMsg.image as Record<string, unknown> | undefined
    const locObj = metaMsg.location as Record<string, unknown> | undefined

    return {
      provider: 'meta',
      channel: 'whatsapp',
      phone: from,
      text: textBody.trim(),
      mediaUrl: imageObj?.id ? `whatsapp-media://${imageObj.id}` : null,
      latitude: locObj?.latitude !== undefined ? Number(locObj.latitude) : null,
      longitude: locObj?.longitude !== undefined ? Number(locObj.longitude) : null,
    }
  }

  // 2. Twilio WhatsApp / SMS webhook payload
  const rawFrom = String(body.From || body.from || '')
  const isWhatsApp = rawFrom.toLowerCase().startsWith('whatsapp:') || String(body.channel || '').toLowerCase() === 'whatsapp'
  const phone = rawFrom.replace(/^whatsapp:/i, '').trim()
  const text = String(body.Body || body.body || body.text || '').trim()
  const mediaUrl = body.MediaUrl0 ? String(body.MediaUrl0) : (body.mediaUrl ? String(body.mediaUrl) : null)
  const latitude = body.Latitude !== undefined ? Number(body.Latitude) : (body.latitude !== undefined ? Number(body.latitude) : null)
  const longitude = body.Longitude !== undefined ? Number(body.Longitude) : (body.longitude !== undefined ? Number(body.longitude) : null)

  return {
    provider: 'twilio',
    channel: isWhatsApp ? 'whatsapp' : 'sms',
    phone,
    text,
    mediaUrl,
    latitude: Number.isFinite(latitude) ? latitude : null,
    longitude: Number.isFinite(longitude) ? longitude : null,
  }
}

function parseCoordsFromText(text: string): { lat: number; lng: number } | null {
  const match = text.match(/(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/)
  if (!match) return null
  const lat = Number(match[1])
  const lng = Number(match[2])
  if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
    return { lat, lng }
  }
  return null
}

/**
 * Meta WhatsApp Cloud API webhook verification challenge.
 */
messagingRouter.get('/', (req, res) => {
  const mode = req.query['hub.mode']
  const token = req.query['hub.verify_token']
  const challenge = req.query['hub.challenge']
  const expectedToken = process.env.WHATSAPP_VERIFY_TOKEN || 'civic-connect-verify'

  if (mode === 'subscribe' && token === expectedToken) {
    res.status(200).send(challenge)
    return
  }
  res.status(403).json({ success: false, error: 'verification_failed' })
})

/**
 * POST /api/v1/webhooks/messaging
 * Two-way Twilio / Meta WhatsApp & SMS conversational reporting bot.
 */
messagingRouter.post('/', async (req, res, next) => {
  try {
    const inbound = parseInboundMessage((req.body || {}) as Record<string, unknown>)
    if (!inbound.phone) {
      res.status(400).json({ success: false, error: 'missing_sender_phone' })
      return
    }

    const db = getFirestore()
    const phoneHash = hashPhone(inbound.phone)
    const sessionRef = db.collection('botSessions').doc(phoneHash)
    const sessionSnap = await sessionRef.get()
    const session = sessionSnap.exists ? (sessionSnap.data() || {}) : {}

    const lower = inbound.text.toLowerCase()
    if (lower === 'reset' || lower === 'cancel') {
      await sessionRef.delete().catch(() => {})
      res.json({
        success: true,
        reply: 'Session reset. Send any message or category number (1-8) to start a new civic report.',
      })
      return
    }

    const currentStep = String(session.step || 'awaiting_category')

    if (currentStep === 'awaiting_category') {
      const matchedCategory =
        CATEGORY_MENU[lower] ||
        Object.entries(CATEGORY_MENU).find(([k]) => lower.includes(k))?.[1]

      if (!matchedCategory) {
        await sessionRef.set(
          {
            phoneHash,
            channel: inbound.channel,
            step: 'awaiting_category',
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        )
        res.json({
          success: true,
          step: 'awaiting_category',
          reply:
            'Welcome to CivicConnect! Reply with a category:\n1. Roads\n2. Water\n3. Sanitation\n4. Electricity\n5. Illegal Construction\n6. Traffic\n7. Noise\n8. Other',
        })
        return
      }

      await sessionRef.set(
        {
          phoneHash,
          channel: inbound.channel,
          category: matchedCategory,
          description: inbound.text,
          step: 'awaiting_photo',
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      )
      res.json({
        success: true,
        step: 'awaiting_photo',
        reply: `Category set to "${matchedCategory}". Please send a photo of the issue (or reply "skip").`,
      })
      return
    }

    if (currentStep === 'awaiting_photo') {
      const skipped = lower === 'skip' || lower === 'none'
      const photoUrl = inbound.mediaUrl || null

      if (!skipped && !photoUrl) {
        res.json({
          success: true,
          step: 'awaiting_photo',
          reply: 'Please attach a photo of the issue, or reply "skip" to continue.',
        })
        return
      }

      await sessionRef.set(
        {
          imageUrl: photoUrl,
          step: 'awaiting_location',
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      )
      res.json({
        success: true,
        step: 'awaiting_location',
        reply: 'Got it! Now please share your GPS location pin (or type "lat, lng" / street address).',
      })
      return
    }

    // Step: awaiting_location -> finalize and write issues/{issueId} with source: 'whatsapp'
    const textCoords = parseCoordsFromText(inbound.text)
    const lat = inbound.latitude ?? textCoords?.lat ?? null
    const lng = inbound.longitude ?? textCoords?.lng ?? null
    const address = inbound.text || (lat !== null ? `${lat}, ${lng}` : 'Reported via WhatsApp')

    const issueRef = db.collection('issues').doc()
    const complaintId = `WA-${new Date().getFullYear()}-${issueRef.id.slice(0, 6).toUpperCase()}`
    const category = String(session.category || 'Other')

    await issueRef.set({
      complaintId,
      title: `${category} (${inbound.channel.toUpperCase()})`,
      description: String(session.description || inbound.text || `Reported via ${inbound.channel}`),
      category,
      address,
      latitude: lat,
      longitude: lng,
      imageUrl: session.imageUrl || null,
      photos: session.imageUrl ? [{ downloadUrl: session.imageUrl }] : [],
      status: 'Pending',
      priority: 'Medium',
      severity: 'Medium',
      source: 'whatsapp',
      messagingChannel: inbound.channel,
      reporterPhone: inbound.phone,
      reporterPhoneHash: phoneHash,
      reportedBy: `whatsapp:${phoneHash}`,
      upvotesCount: 0,
      upvoterUids: [],
      mergedTicketIds: [],
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    })

    await sessionRef.delete().catch(() => {})

    res.status(201).json({
      success: true,
      completed: true,
      issueId: issueRef.id,
      complaintId,
      reply: `Thank you! Your report ${complaintId} (${category}) has been registered. We will send live status updates here.`,
    })
  } catch (err) {
    next(err)
  }
})
