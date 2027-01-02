import { describe, expect, it } from 'vitest'
import { validateMunicipalServiceCoverage } from './municipalCoverage'

const polygon = (id, coordinates, extra = {}) => ({
  type: 'Feature',
  id,
  properties: { wardId: id, ...extra },
  geometry: { type: 'Polygon', coordinates },
})

const square = [
  [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
    [0, 0],
  ],
]

const areas = {
  type: 'FeatureCollection',
  features: [
    polygon('WARD-01', square, {
      eligibleDepartments: ['Roads', 'Water'],
    }),
  ],
}

describe('validateMunicipalServiceCoverage', () => {
  it('accepts coordinates inside a configured municipal area', () => {
    const result = validateMunicipalServiceCoverage(
      { lat: 5, lng: 5 },
      areas,
      'Roads',
    )

    expect(result.inJurisdiction).toBe(true)
    expect(result.status).toBe('SUPPORTED')
    expect(result.departmentEligible).toBe(true)
    expect(result.selectedArea.id).toBe('WARD-01')
  })

  it('includes coordinates on polygon boundaries', () => {
    const result = validateMunicipalServiceCoverage(
      { lat: 5, lng: 0 },
      areas,
    )

    expect(result.inJurisdiction).toBe(true)
  })

  it('identifies coordinates outside supported areas', () => {
    const result = validateMunicipalServiceCoverage(
      { lat: 15, lng: 15 },
      areas,
    )

    expect(result.inJurisdiction).toBe(false)
    expect(result.status).toBe('OUTSIDE_SERVICE_AREA')
  })

  it('rejects invalid coordinates', () => {
    const result = validateMunicipalServiceCoverage(
      { lat: 95, lng: 10 },
      areas,
    )

    expect(result.status).toBe('INVALID_COORDINATES')
  })

  it('resolves overlapping areas by priority then ID', () => {
    const overlapping = {
      type: 'FeatureCollection',
      features: [
        polygon('WARD-02', square, { priority: 1 }),
        polygon('WARD-01', square, { priority: 2 }),
      ],
    }

    const result = validateMunicipalServiceCoverage(
      { lat: 5, lng: 5 },
      overlapping,
    )

    expect(result.matchedAreas).toHaveLength(2)
    expect(result.selectedArea.id).toBe('WARD-01')
  })

  it('rejects invalid polygon definitions', () => {
    const invalid = {
      type: 'FeatureCollection',
      features: [
        polygon('BAD-WARD', [[[0, 0], [10, 0], [10, 10]]]),
      ],
    }

    expect(() =>
      validateMunicipalServiceCoverage({ lat: 5, lng: 5 }, invalid),
    ).toThrow(/Invalid polygon definition/)
  })

  it('identifies department ineligibility', () => {
    const result = validateMunicipalServiceCoverage(
      { lat: 5, lng: 5 },
      areas,
      'Electricity',
    )

    expect(result.inJurisdiction).toBe(true)
    expect(result.departmentEligible).toBe(false)
  })
})
