import { useState, useEffect } from 'react'
import {
  CheckCircle2,
  Loader2,
  Pin,
  Plus,
  Radio,
} from 'lucide-react'
import toast from 'react-hot-toast'
import { useAuth } from '@/hooks/useAuth'
import {
  TOWNHALL_STATUSES,
  createTownhall,
  moderateTownhallQuestion,
  subscribeTownhallQuestions,
  subscribeTownhalls,
  updateTownhallStatus,
} from '@/firebase/townhalls'
import { getNormalizedWards } from '@/utils/wardBoundaries'
import { PageHeader } from '@/components/common/PageHeader'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export function AdminTownhallsPage() {
  const { user } = useAuth()
  const wards = getNormalizedWards()

  const [townhalls, setTownhalls] = useState([])
  const [selectedId, setSelectedId] = useState(null)
  const [questions, setQuestions] = useState([])
  const [replyDrafts, setReplyDrafts] = useState({})
  const [loading, setLoading] = useState(true)

  // New Townhall form
  const [title, setTitle] = useState('')
  const [wardId, setWardId] = useState(wards[0]?.wardId || 'WARD-01')
  const [hostName, setHostName] = useState('')
  const [scheduledAt, setScheduledAt] = useState('')
  const [streamUrl, setStreamUrl] = useState('')
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    const unsub = subscribeTownhalls(
      (list) => {
        setTownhalls(list)
        setLoading(false)
        setSelectedId((prev) => (prev && list.some((t) => t.id === prev) ? prev : list[0]?.id || null))
      },
      () => setLoading(false)
    )
    return () => unsub()
  }, [])

  useEffect(() => {
    if (!selectedId) {
      setQuestions([])
      return undefined
    }
    return subscribeTownhallQuestions(
      selectedId,
      (list) => setQuestions(list),
      () => {}
    )
  }, [selectedId])

  const handleCreateTownhall = async (e) => {
    e.preventDefault()
    if (creating) return
    setCreating(true)
    try {
      const created = await createTownhall({
        wardId,
        title,
        hostName,
        scheduledAt: scheduledAt || new Date().toISOString(),
        status: 'Upcoming',
        streamUrl,
        actorUid: user?.uid,
      })
      setTitle('')
      setHostName('')
      setStreamUrl('')
      setSelectedId(created.id)
      toast.success('Townhall session scheduled!')
    } catch (err) {
      toast.error(err?.message || 'Failed to schedule townhall')
    } finally {
      setCreating(false)
    }
  }

  const handleModerate = async (q, { answered, pinned }) => {
    const officialReply = replyDrafts[q.id] ?? q.officialReply ?? ''
    try {
      await moderateTownhallQuestion({
        townhallId: selectedId,
        questionId: q.id,
        answered,
        pinned,
        officialReply,
        actorUid: user?.uid,
      })
      toast.success('Question moderation saved!')
    } catch (err) {
      toast.error(err?.message || 'Failed to update question')
    }
  }

  return (
    <div className="space-y-6" data-testid="admin-townhalls-page">
      <PageHeader
        title="Townhall Moderator Console"
        description="Schedule ward townhalls, manage live streams, mark questions answered, and pin official responses."
      />

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Plus className="h-4 w-4 text-primary-600" />
            Schedule New Ward Townhall
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleCreateTownhall} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 items-end">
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
              <Label className="text-xs">Townhall Title</Label>
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Monsoon Readiness Q&A"
                className="h-9 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Host Official</Label>
              <Input
                value={hostName}
                onChange={(e) => setHostName(e.target.value)}
                placeholder="Commissioner / Ward Engineer"
                className="h-9 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Stream URL (Optional)</Label>
              <Input
                value={streamUrl}
                onChange={(e) => setStreamUrl(e.target.value)}
                placeholder="https://youtube.com/live/..."
                className="h-9 text-xs"
              />
            </div>
            <div className="flex gap-2">
              <Input
                type="datetime-local"
                value={scheduledAt}
                onChange={(e) => setScheduledAt(e.target.value)}
                className="h-9 text-xs"
              />
              <Button type="submit" size="sm" disabled={creating} className="h-9 shrink-0">
                {creating ? 'Saving...' : 'Create'}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {loading ? (
        <div className="flex items-center justify-center py-8 text-sm text-gray-500">
          <Loader2 className="h-4 w-4 animate-spin mr-2" /> Loading sessions...
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[300px_1fr]">
          <div className="space-y-2.5">
            {townhalls.map((th) => (
              <div
                key={th.id}
                onClick={() => setSelectedId(th.id)}
                className={`cursor-pointer rounded-xl border p-3.5 space-y-2 ${
                  selectedId === th.id
                    ? 'border-primary-600 bg-primary-50/50 dark:border-primary-500 dark:bg-primary-950/30'
                    : 'border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <Badge variant="outline" className="text-[10px] font-mono">
                    {th.wardId}
                  </Badge>
                  <select
                    value={th.status}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => updateTownhallStatus(th.id, e.target.value)}
                    className="rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-1.5 py-0.5 text-[11px]"
                  >
                    {TOWNHALL_STATUSES.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </div>
                <p className="text-sm font-semibold text-gray-900 dark:text-white">{th.title}</p>
                <p className="text-xs text-gray-500">Host: {th.hostName}</p>
              </div>
            ))}
          </div>

          <div className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500 flex items-center gap-1.5">
              <Radio className="h-3.5 w-3.5 text-primary-600" />
              Moderate Q&amp;A Queue ({questions.length} Questions)
            </h3>

            {questions.map((q) => (
              <Card key={q.id}>
                <CardContent className="p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      <Badge variant="secondary" className="text-[10px]">
                        {q.upvotesCount || 0} Upvotes
                      </Badge>
                      <span className="text-xs font-semibold">{q.authorName || 'Citizen'}</span>
                      {q.answered && <Badge variant="success" className="text-[10px]">Answered</Badge>}
                      {q.pinned && <Badge variant="warning" className="text-[10px]">Pinned</Badge>}
                    </div>
                  </div>

                  <p className="text-sm text-gray-800 dark:text-gray-200">{q.text}</p>

                  <textarea
                    rows={2}
                    value={replyDrafts[q.id] ?? q.officialReply ?? ''}
                    onChange={(e) =>
                      setReplyDrafts((prev) => ({ ...prev, [q.id]: e.target.value }))
                    }
                    placeholder="Write official municipal response..."
                    className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-2 text-xs"
                  />

                  <div className="flex flex-wrap items-center gap-2 justify-end">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8 text-xs gap-1"
                      onClick={() =>
                        handleModerate(q, { answered: true, pinned: !q.pinned })
                      }
                    >
                      <Pin className="h-3.5 w-3.5" />
                      {q.pinned ? 'Unpin Response' : 'Pin Response'}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      className="h-8 text-xs gap-1 bg-emerald-600 hover:bg-emerald-700 text-white"
                      onClick={() =>
                        handleModerate(q, { answered: true, pinned: true })
                      }
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Mark Answered &amp; Pin
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
