import { describe, it, expect } from 'vitest'
import { scrubPiiText, fuzzCoordinate, anonymizeComplaintRecord } from './openDataScrubber'

describe('openDataScrubber hardened PII/ID redaction (#635)', () => {
  it('redacts emails, Aadhaar/SSN IDs, and 7+ digit phones while preserving short numbers and dates', () => {
    const input = 'Contact john@example.com or +91 9876543210, ID 1234-5678-9012, Ward 12 block 4'
    const clean = scrubPiiText(input)
    expect(clean).toContain('[REDACTED_EMAIL]')
    expect(clean).toContain('[REDACTED_PHONE]')
    expect(clean).toContain('[REDACTED_ID]')
    expect(clean).toContain('Ward 12 block 4')
    expect(clean).not.toContain('9876543210')
    expect(clean).not.toContain('1234-5678-9012')
  })

  it('fuzzes coordinates to 3 decimals (~100m grid)', () => {
    expect(fuzzCoordinate(28.613945, 3)).toBe(28.614)
    expect(fuzzCoordinate(77.209012, 3)).toBe(77.209)
    expect(fuzzCoordinate('invalid')).toBeNull()
  })

  it('anonymizes complaint records without leaking PII', () => {
    const clean = anonymizeComplaintRecord({
      id: 'doc-1',
      complaintId: 'CMP-100',
      title: 'Water leak near 9876543210',
      latitude: 28.613945,
      longitude: 77.209012,
      zoneName: 'Central',
      reportedBy: 'uid-secret',
    })
    expect(clean.title).toContain('[REDACTED_PHONE]')
    expect(clean.zoneName).toBe('Central')
    expect(clean).not.toHaveProperty('reportedBy')
  })
})
