import { describe, it, expect, vi } from 'vitest'

vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: vi.fn((_path, handler) => handler) }))
vi.mock('firebase-admin/app', () => ({ getApps: () => [], initializeApp: vi.fn() }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn() }))

import { transcribeAndTranslateVoiceNote } from './voiceTranscription.js'
import { fetchMediaAsInlineData, isAllowedMediaUrl } from './mediaFetch.js'

describe('mediaFetch SSRF & multimodal guards (#633)', () => {
  it('allows only HTTPS Firebase/GCS Storage hosts by default', () => {
    expect(isAllowedMediaUrl('https://firebasestorage.googleapis.com/v0/b/demo/o/voice.webm')).toBe(true)
    expect(isAllowedMediaUrl('https://storage.googleapis.com/demo/photo.jpg')).toBe(true)
    expect(isAllowedMediaUrl('http://firebasestorage.googleapis.com/insecure.jpg')).toBe(false)
    expect(isAllowedMediaUrl('http://169.254.169.254/latest/meta-data/')).toBe(false)
    expect(isAllowedMediaUrl('https://evil.example.com/photo.jpg')).toBe(false)
  })

  it('rejects oversized or disallowed MIME media payloads', async () => {
    await expect(
      fetchMediaAsInlineData('https://storage.googleapis.com/demo/file.exe', {
        expectedMimePrefix: 'image/',
        fetchFn: vi.fn().mockResolvedValue({
          ok: true,
          headers: { get: (k) => (k === 'content-type' ? 'application/octet-stream' : '12') },
          arrayBuffer: async () => new ArrayBuffer(12),
        }),
      })
    ).rejects.toThrow(/MIME type/i)
  })
})

describe('voiceTranscription Gemini multimodal pipeline (#633)', () => {
  it('fetches trusted Storage audio into inlineData and authenticates via x-goog-api-key header', async () => {
    const audioBytes = new Uint8Array([1, 2, 3, 4]).buffer
    const mockMediaFetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: { get: (k) => (k === 'content-type' ? 'audio/webm' : '4') },
      arrayBuffer: async () => audioBytes,
    })
    const mockGeminiFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                detectedLanguage: 'hi-IN',
                originalTranscript: 'सड़क पर गड्ढा है',
                englishTitle: 'Pothole on road',
                englishTranslation: 'There is a pothole on the road.',
                englishSummary: 'Citizen reported a road pothole.',
              }),
            }],
          },
        }],
      }),
    })

    const res = await transcribeAndTranslateVoiceNote(
      { audioUrl: 'https://firebasestorage.googleapis.com/v0/b/app/o/memo.webm', mimeType: 'audio/webm', speechLanguage: 'hi-IN' },
      { geminiApiKey: 'secret-key', fetchFn: mockGeminiFetch, mediaFetchFn: mockMediaFetch }
    )

    expect(res.source).toBe('gemini-1.5-flash')
    expect(mockMediaFetch).toHaveBeenCalledTimes(1)
    const [url, init] = mockGeminiFetch.mock.calls[0]
    expect(url).not.toContain('key=')
    expect(init.headers['x-goog-api-key']).toBe('secret-key')
    const body = JSON.parse(init.body)
    expect(body.generationConfig.responseMimeType).toBe('application/json')
    expect(body.contents[0].parts[1].inlineData).toEqual({
      mimeType: 'audio/webm',
      data: Buffer.from(audioBytes).toString('base64'),
    })
  })

  it('falls back safely when audio URL host is untrusted (SSRF blocked)', async () => {
    const mockFetch = vi.fn()
    const res = await transcribeAndTranslateVoiceNote(
      { audioUrl: 'http://127.0.0.1:8080/internal', existingTranscript: 'fallback text' },
      { geminiApiKey: 'secret-key', fetchFn: mockFetch }
    )
    expect(mockFetch).not.toHaveBeenCalled()
    expect(res.source).toBe('fallback')
    expect(res.originalTranscript).toBe('fallback text')
  })
})
