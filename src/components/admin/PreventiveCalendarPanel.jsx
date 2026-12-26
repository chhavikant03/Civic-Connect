import { useState, useEffect } from 'react'
import {
  CalendarClock,
  Edit3,
  Loader2,
  Pause,
  Play,
  Plus,
  Zap,
} from 'lucide-react'
import toast from 'react-hot-toast'
import { useAuth } from '@/hooks/useAuth'
import {
  createMaintenanceSchedule,
  subscribeMaintenanceSchedules,
  triggerPreventiveInspectionNow,
  updateMaintenanceSchedule,
} from '@/firebase/maintenanceSchedules'
import { getNormalizedWards } from '@/utils/wardBoundaries'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

const DEPARTMENTS = ['Roads', 'Water', 'Sanitation', 'Electricity', 'Public Safety']

function formatNextRun(ts) {
  if (!ts) return 'Not scheduled'
  const date = typeof ts?.toDate === 'function' ? ts.toDate() : new Date(ts)
  return Number.isNaN(date.getTime()) ? 'Invalid date' : date.toLocaleDateString()
}

export function PreventiveCalendarPanel() {
  const { user } = useAuth()
  const wards = getNormalizedWards()

  const [schedules, setSchedules] = useState([])
  const [loading, setLoading] = useState(true)

  // New schedule form state
  const [wardId, setWardId] = useState(wards[0]?.wardId || 'WARD-01')
  const [department, setDepartment] = useState('Sanitation')
  const [assetType, setAssetType] = useState('')
  const [cronIntervalDays, setCronIntervalDays] = useState(30)
  const [nextRunDate, setNextRunDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [checklistInput, setChecklistInput] = useState('')
  const [creating, setCreating] = useState(false)

  // Inline editing state
  const [editingId, setEditingId] = useState(null)
  const [editInterval, setEditInterval] = useState(30)
  const [editDate, setEditDate] = useState('')
  const [triggeringId, setTriggeringId] = useState(null)

  useEffect(() => {
    const unsub = subscribeMaintenanceSchedules(
      (list) => {
        setSchedules(list)
        setLoading(false)
      },
      () => setLoading(false)
    )
    return () => unsub()
  }, [])

  const handleCreate = async (e) => {
    e.preventDefault()
    if (!assetType.trim()) {
      toast.error('Please enter an asset type (e.g., Storm Drain, Transformer).')
      return
    }
    setCreating(true)
    try {
      const checklistTemplate = checklistInput
        .split(/\n|,/)
        .map((s) => s.trim())
        .filter(Boolean)
      await createMaintenanceSchedule({
        wardId,
        department,
        assetType,
        cronIntervalDays: Number(cronIntervalDays) || 30,
        nextRunAt: new Date(nextRunDate || Date.now()),
        checklistTemplate,
        actorUid: user?.uid,
      })
      setAssetType('')
      setChecklistInput('')
      toast.success('Preventive maintenance schedule created!')
    } catch (err) {
      toast.error(err?.message || 'Failed to create schedule')
    } finally {
      setCreating(false)
    }
  }

  const handleTogglePause = async (sched) => {
    try {
      await updateMaintenanceSchedule(sched.id, { paused: !sched.paused })
      toast.success(sched.paused ? 'Schedule resumed.' : 'Schedule paused.')
    } catch (err) {
      toast.error(err?.message || 'Failed to update schedule')
    }
  }

  const handleSaveEdit = async (schedId) => {
    try {
      await updateMaintenanceSchedule(schedId, {
        cronIntervalDays: Number(editInterval) || 30,
        ...(editDate ? { nextRunAt: new Date(editDate) } : {}),
      })
      setEditingId(null)
      toast.success('Schedule updated.')
    } catch (err) {
      toast.error(err?.message || 'Failed to save changes')
    }
  }

  const handleTriggerNow = async (sched) => {
    setTriggeringId(sched.id)
    try {
      const res = await triggerPreventiveInspectionNow(sched, user?.uid)
      toast.success(`Triggered preventive inspection (${res.complaintId})!`)
    } catch (err) {
      toast.error(err?.message || 'Failed to trigger inspection')
    } finally {
      setTriggeringId(null)
    }
  }

  return (
    <div className="space-y-6" data-testid="preventive-calendar-panel">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Plus className="h-4 w-4 text-primary-600" />
            Add Recurring Preventive Maintenance Schedule
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleCreate} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6 items-end">
            <div className="space-y-1">
              <Label className="text-xs">Ward</Label>
              <select
                value={wardId}
                onChange={(e) => setWardId(e.target.value)}
                className="w-full h-9 rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 px-2.5 text-xs"
              >
                {wards.map((w) => (
                  <option key={w.wardId} value={w.wardId}>
                    {w.wardId} — {w.wardName}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Department</Label>
              <select
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                className="w-full h-9 rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 px-2.5 text-xs"
              >
                {DEPARTMENTS.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Asset Type</Label>
              <Input
                value={assetType}
                onChange={(e) => setAssetType(e.target.value)}
                placeholder="Storm Drain / Transformer"
                className="h-9 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Interval (Days)</Label>
              <Input
                type="number"
                min={1}
                value={cronIntervalDays}
                onChange={(e) => setCronIntervalDays(e.target.value)}
                className="h-9 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Next Run Date</Label>
              <Input
                type="date"
                value={nextRunDate}
                onChange={(e) => setNextRunDate(e.target.value)}
                className="h-9 text-xs"
              />
            </div>
            <Button type="submit" size="sm" disabled={creating} className="h-9">
              {creating ? 'Adding...' : 'Add Schedule'}
            </Button>
            <div className="sm:col-span-2 lg:col-span-6 space-y-1">
              <Label className="text-xs">Checklist Template (comma or newline separated)</Label>
              <Input
                value={checklistInput}
                onChange={(e) => setChecklistInput(e.target.value)}
                placeholder="Desilt drain grate, Inspect cover bolts, Test flow sensor"
                className="h-8 text-xs"
              />
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <CalendarClock className="h-4 w-4 text-primary-600" />
            Preventive Maintenance Calendar ({schedules.length})
          </CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center gap-2 text-sm text-gray-500 py-4">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading preventive schedules...
            </div>
          ) : schedules.length === 0 ? (
            <p className="text-sm text-gray-500 py-4">
              No preventive maintenance schedules configured yet.
            </p>
          ) : (
            <div className="space-y-3">
              {schedules.map((sched) => (
                <div
                  key={sched.id}
                  className="rounded-lg border border-gray-200 dark:border-gray-800 p-3.5 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {sched.wardId}
                      </Badge>
                      <Badge variant="secondary" className="text-[10px]">
                        {sched.department}
                      </Badge>
                      <Badge variant={sched.paused ? 'warning' : 'success'} className="text-[10px]">
                        {sched.paused ? 'Paused' : 'Active'}
                      </Badge>
                      <span className="text-sm font-semibold text-gray-900 dark:text-white">
                        {sched.assetType}
                      </span>
                    </div>
                    <span className="text-xs font-mono text-gray-500">
                      Every {sched.cronIntervalDays}d • Next: {formatNextRun(sched.nextRunAt)}
                    </span>
                  </div>

                  {Array.isArray(sched.checklistTemplate) && sched.checklistTemplate.length > 0 && (
                    <p className="text-xs text-gray-600 dark:text-gray-400">
                      Checklist: {sched.checklistTemplate.join(' • ')}
                    </p>
                  )}

                  {editingId === sched.id && (
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-gray-100 dark:border-gray-800">
                      <Input
                        type="number"
                        min={1}
                        value={editInterval}
                        onChange={(e) => setEditInterval(e.target.value)}
                        className="h-8 w-24 text-xs"
                      />
                      <Input
                        type="date"
                        value={editDate}
                        onChange={(e) => setEditDate(e.target.value)}
                        className="h-8 w-40 text-xs"
                      />
                      <Button size="sm" className="h-8 text-xs" onClick={() => handleSaveEdit(sched.id)}>
                        Save
                      </Button>
                      <Button size="sm" variant="ghost" className="h-8 text-xs" onClick={() => setEditingId(null)}>
                        Cancel
                      </Button>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs gap-1"
                      onClick={() => handleTogglePause(sched)}
                    >
                      {sched.paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
                      {sched.paused ? 'Resume' : 'Pause'}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs gap-1"
                      onClick={() => {
                        setEditingId(sched.id)
                        setEditInterval(sched.cronIntervalDays || 30)
                        setEditDate('')
                      }}
                    >
                      <Edit3 className="h-3 w-3" /> Edit
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={triggeringId === sched.id}
                      className="h-7 text-xs gap-1"
                      onClick={() => handleTriggerNow(sched)}
                    >
                      <Zap className="h-3 w-3" />
                      {triggeringId === sched.id ? 'Triggering...' : 'Trigger Inspection Now'}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
