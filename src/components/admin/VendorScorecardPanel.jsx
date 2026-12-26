import { useState, useEffect } from 'react'
import {
  Building2,
  FileSpreadsheet,
  Loader2,
  Plus,
  Star,
} from 'lucide-react'
import toast from 'react-hot-toast'
import {
  createContractor,
  exportVendorScorecardCsv,
  subscribeContractors,
} from '@/firebase/contractors'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export function VendorScorecardPanel() {
  const [contractors, setContractors] = useState([])
  const [loading, setLoading] = useState(true)
  const [name, setName] = useState('')
  const [licenseId, setLicenseId] = useState('')
  const [departmentsInput, setDepartmentsInput] = useState('Roads, Sanitation')
  const [activeContracts, setActiveContracts] = useState(1)
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    return subscribeContractors(
      (list) => {
        setContractors(list)
        setLoading(false)
      },
      () => setLoading(false)
    )
  }, [])

  const handleAddContractor = async (e) => {
    e.preventDefault()
    if (creating) return
    setCreating(true)
    try {
      const departments = departmentsInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      await createContractor({
        name,
        licenseId,
        departments,
        activeContracts: Number(activeContracts) || 1,
      })
      setName('')
      setLicenseId('')
      toast.success('Contractor added to accountability ledger!')
    } catch (err) {
      toast.error(err?.message || 'Failed to add contractor')
    } finally {
      setCreating(false)
    }
  }

  const handleExportCsv = () => {
    if (contractors.length === 0) {
      toast.error('No contractor records to export.')
      return
    }
    exportVendorScorecardCsv(contractors)
    toast.success('Vendor accountability scorecard CSV exported!')
  }

  return (
    <div className="space-y-6" data-testid="vendor-scorecard-panel">
      <Card>
        <CardHeader className="pb-3 flex flex-row items-center justify-between gap-2 flex-wrap">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <Building2 className="h-4 w-4 text-primary-600" />
              Municipal Contractor &amp; Vendor Accountability Ledger
            </CardTitle>
            <p className="text-xs text-gray-500 mt-0.5">
              Tracks external vendor reopen rates, active contracts, and citizen quality ratings for procurement reviews.
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="export-vendor-csv-btn"
            onClick={handleExportCsv}
            className="h-8 gap-1.5 text-xs"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            Export Procurement CSV
          </Button>
        </CardHeader>

        <CardContent>
          <form onSubmit={handleAddContractor} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 items-end">
            <div className="space-y-1">
              <Label className="text-xs">Contractor / Vendor Name</Label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Apex Infra Works Pvt Ltd"
                className="h-9 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">License ID</Label>
              <Input
                value={licenseId}
                onChange={(e) => setLicenseId(e.target.value)}
                placeholder="MUN-LIC-2026-089"
                className="h-9 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Departments (comma-separated)</Label>
              <Input
                value={departmentsInput}
                onChange={(e) => setDepartmentsInput(e.target.value)}
                className="h-9 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Active Contracts</Label>
              <Input
                type="number"
                min={0}
                value={activeContracts}
                onChange={(e) => setActiveContracts(e.target.value)}
                className="h-9 text-xs"
              />
            </div>
            <Button type="submit" size="sm" disabled={creating} className="h-9 gap-1">
              <Plus className="h-3.5 w-3.5" />
              {creating ? 'Adding...' : 'Register Vendor'}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="flex items-center justify-center py-10 text-sm text-gray-500">
              <Loader2 className="h-4 w-4 animate-spin mr-2" /> Loading vendor scorecards...
            </div>
          ) : contractors.length === 0 ? (
            <div className="p-8 text-center text-sm text-gray-500">
              No contractors registered yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="border-b border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-900/60 text-gray-500">
                  <tr>
                    <th className="py-3 px-4">Contractor</th>
                    <th className="py-3 px-4">License ID</th>
                    <th className="py-3 px-4">Departments</th>
                    <th className="py-3 px-4">Active Contracts</th>
                    <th className="py-3 px-4">Reopen Rate</th>
                    <th className="py-3 px-4 text-right">Avg Quality</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                  {contractors.map((c) => {
                    const highReopen = Number(c.reopenRate) > 15
                    return (
                      <tr key={c.id}>
                        <td className="py-3 px-4 font-semibold text-gray-900 dark:text-white">
                          {c.name}
                        </td>
                        <td className="py-3 px-4 font-mono text-gray-500">{c.licenseId}</td>
                        <td className="py-3 px-4">
                          <div className="flex flex-wrap gap-1">
                            {(c.departments || []).map((d) => (
                              <Badge key={d} variant="outline" className="text-[10px]">
                                {d}
                              </Badge>
                            ))}
                          </div>
                        </td>
                        <td className="py-3 px-4 font-mono">{c.activeContracts || 0}</td>
                        <td className="py-3 px-4">
                          <Badge variant={highReopen ? 'destructive' : 'success'} className="text-[10px]">
                            {c.reopenRate || 0}% ({c.reopenedCount || 0}/{c.totalResolved || 0})
                          </Badge>
                        </td>
                        <td className="py-3 px-4 text-right font-semibold text-amber-600">
                          <span className="inline-flex items-center gap-1">
                            <Star className="h-3.5 w-3.5 fill-current" />
                            {c.avgQualityRating > 0 ? c.avgQualityRating : 'N/A'}
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
