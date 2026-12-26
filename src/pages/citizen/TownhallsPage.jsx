import { useState, useEffect, useMemo } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowBigUp,
  Calendar,
  CheckCircle2,
  ExternalLink,
  Loader2,
  MessageSquarePlus,
  Pin,
  Radio,
  UserCheck,
  Video,
} from 'lucide-react'
import toast from 'react-hot-toast'
import { useAuth } from '@/hooks/useAuth'
import {
  subscribeTownhalls,
  subscribeTownhallQuestions,
  submitTownhallQuestion,
  toggleTownhallQuestionUpvote,
} from '@/firebase/townhalls'
import { PageHeader } from '@/components/common/PageHeader'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

const statusBadgeVariant = {
  Live: 'destructive',
  Upcoming: 'default',
  Ended: 'secondary',
}

export function TownhallsPage() {
  const { user } = useAuth()
  const [townhalls, setTownhalls] = useState([])
  const [loading, setLoading] = useState(true)
  const [selectedId, setSelectedId] = useState(null)
  const [questions, setQuestions] = useState([])
  const [questionText, setQuestionText] = useState('')
  const [linkedIssueId, setLinkedIssueId] = useState('')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    const unsub = subscribeTownhalls(
      (list) => {
        setTownhalls(list)
        setLoading(false)
        setSelectedId((prev) => {
          if (prev && list.some((t) => t.id === prev)) return prev
          const liveFirst = list.find((t) => t.status === 'Live') || list[0]
          return liveFirst?.id || null
        })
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

  const selectedTownhall = useMemo(
    () => townhalls.find((t) => t.id === selectedId) || null,
    [townhalls, selectedId]
  )

  const handleAskQuestion = async (e) => {
    e.preventDefault()
    if (!selectedId || submitting) return
    if (!questionText.trim()) {
      toast.error('Please enter your question first.')
      return
    }
    setSubmitting(true)
    try {
      await submitTownhallQuestion({
        townhallId: selectedId,
        authorUid: user?.uid,
        authorName: user?.name || user?.displayName || 'Citizen',
        text: questionText,
        linkedIssueId,
      })
      setQuestionText('')
      setLinkedIssueId('')
      toast.success('Question posted to Townhall Q&A!')
    } catch (err) {
      toast.error(err?.message || 'Failed to submit question')
    } finally {
      setSubmitting(false)
    }
  }

  const handleToggleUpvote = async (question) => {
    if (!user?.uid || !selectedId) return
    try {
      await toggleTownhallQuestionUpvote({
        townhallId: selectedId,
        questionId: question.id,
        uid: user.uid,
      })
    } catch (err) {
      toast.error(err?.message || 'Failed to upvote question')
    }
  }

  return (
    <div className="space-y-6" data-testid="citizen-townhalls-page">
      <PageHeader
        title="Public Municipal Townhall & Live Q&A Hub"
        description="Join ward-level municipal townhalls, upvote community questions, and read official responses."
      />

      {loading ? (
        <div className="flex items-center justify-center py-12 text-sm text-gray-500">
          <Loader2 className="h-5 w-5 animate-spin mr-2" /> Loading townhalls...
        </div>
      ) : townhalls.length === 0 ? (
        <Card>
          <CardContent className="p-8 text-center text-sm text-gray-500">
            No municipal townhall sessions scheduled yet.
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
          {/* Townhall Session Selector */}
          <div className="space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-gray-500">
              Ward Townhall Sessions ({townhalls.length})
            </h2>
            {townhalls.map((th) => {
              const active = th.id === selectedId
              return (
                <button
                  key={th.id}
                  type="button"
                  onClick={() => setSelectedId(th.id)}
                  className={`w-full text-left rounded-xl border p-3.5 transition ${
                    active
                      ? 'border-primary-600 bg-primary-50/60 dark:border-primary-500 dark:bg-primary-950/30'
                      : 'border-gray-200 bg-white hover:border-gray-300 dark:border-gray-800 dark:bg-gray-900'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant={statusBadgeVariant[th.status] || 'default'} className="text-[10px]">
                      {th.status === 'Live' && <Radio className="h-3 w-3 mr-1 animate-pulse" />}
                      {th.status}
                    </Badge>
                    <Badge variant="outline" className="text-[10px] font-mono">
                      {th.wardId}
                    </Badge>
                  </div>
                  <p className="text-sm font-semibold text-gray-900 dark:text-white mt-2">
                    {th.title}
                  </p>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                    Host: {th.hostName}
                  </p>
                </button>
              )
            })}
          </div>

          {/* Active Townhall & Live Q&A */}
          {selectedTownhall && (
            <div className="space-y-5">
              <Card>
                <CardHeader className="pb-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <Badge variant={statusBadgeVariant[selectedTownhall.status] || 'default'}>
                          {selectedTownhall.status}
                        </Badge>
                        <Badge variant="outline">{selectedTownhall.wardId}</Badge>
                      </div>
                      <CardTitle className="text-lg mt-2">{selectedTownhall.title}</CardTitle>
                      <div className="flex flex-wrap items-center gap-4 text-xs text-gray-500 mt-1.5">
                        <span className="inline-flex items-center gap-1">
                          <UserCheck className="h-3.5 w-3.5" /> Host: {selectedTownhall.hostName}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="h-3.5 w-3.5" />
                          {new Date(selectedTownhall.scheduledAt).toLocaleString()}
                        </span>
                      </div>
                    </div>

                    {selectedTownhall.streamUrl && (
                      <Button size="sm" className="gap-1.5" asChild>
                        <a
                          href={selectedTownhall.streamUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          <Video className="h-4 w-4" />
                          Join Live Stream
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      </Button>
                    )}
                  </div>
                </CardHeader>
              </Card>

              {/* Ask a Question Form */}
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <MessageSquarePlus className="h-4 w-4 text-primary-600" />
                    Ask a Question for {selectedTownhall.wardId}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <form onSubmit={handleAskQuestion} className="space-y-3">
                    <div className="space-y-1">
                      <Label htmlFor="townhall-question-input" className="text-xs">
                        Your Question
                      </Label>
                      <textarea
                        id="townhall-question-input"
                        rows={2}
                        value={questionText}
                        onChange={(e) => setQuestionText(e.target.value)}
                        placeholder="Ask about ongoing ward works, drainage, road repair schedules..."
                        className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-2 text-xs"
                      />
                    </div>
                    <div className="flex flex-wrap items-end gap-3">
                      <div className="flex-1 min-w-[180px] space-y-1">
                        <Label htmlFor="townhall-linked-issue" className="text-xs">
                          Linked Complaint ID (Optional)
                        </Label>
                        <Input
                          id="townhall-linked-issue"
                          value={linkedIssueId}
                          onChange={(e) => setLinkedIssueId(e.target.value)}
                          placeholder="e.g. CMP-2026-0042"
                          className="h-8 text-xs"
                        />
                      </div>
                      <Button type="submit" size="sm" disabled={submitting} className="h-8 text-xs">
                        {submitting ? 'Posting...' : 'Post Question'}
                      </Button>
                    </div>
                  </form>
                </CardContent>
              </Card>

              {/* Live Q&A List sorted by pinned + upvotes */}
              <div className="space-y-3" data-testid="townhall-questions-list">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500">
                  Live Citizen Questions ({questions.length})
                </h3>

                {questions.length === 0 ? (
                  <Card>
                    <CardContent className="p-6 text-center text-xs text-gray-500">
                      No questions yet. Be the first to ask!
                    </CardContent>
                  </Card>
                ) : (
                  questions.map((q) => {
                    const hasUpvoted = Boolean(user?.uid && q.upvoterUids?.includes(user.uid))
                    return (
                      <Card
                        key={q.id}
                        className={q.pinned ? 'border-amber-300 dark:border-amber-800/60' : ''}
                      >
                        <CardContent className="p-4 flex items-start gap-3">
                          <button
                            type="button"
                            onClick={() => handleToggleUpvote(q)}
                            aria-pressed={hasUpvoted}
                            className={`flex flex-col items-center justify-center rounded-lg border px-2.5 py-1.5 text-xs font-bold transition shrink-0 ${
                              hasUpvoted
                                ? 'border-primary-600 bg-primary-50 text-primary-700 dark:border-primary-500 dark:bg-primary-950/60 dark:text-primary-300'
                                : 'border-gray-200 bg-gray-50 text-gray-700 hover:border-primary-400 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-300'
                            }`}
                          >
                            <ArrowBigUp className={`h-4 w-4 ${hasUpvoted ? 'fill-current' : ''}`} />
                            <span>{q.upvotesCount || 0}</span>
                          </button>

                          <div className="min-w-0 flex-1 space-y-2">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-semibold text-gray-900 dark:text-white">
                                {q.authorName || 'Citizen'}
                              </span>
                              {q.pinned && (
                                <Badge variant="warning" className="text-[10px] gap-1">
                                  <Pin className="h-2.5 w-2.5" /> Pinned
                                </Badge>
                              )}
                              {q.answered && (
                                <Badge variant="success" className="text-[10px] gap-1">
                                  <CheckCircle2 className="h-2.5 w-2.5" /> Answered
                                </Badge>
                              )}
                              {q.linkedIssueId && (
                                <Link
                                  to={`/complaints/${encodeURIComponent(q.linkedIssueId)}`}
                                  className="text-[11px] font-mono text-primary-600 hover:underline"
                                >
                                  #{q.linkedIssueId}
                                </Link>
                              )}
                            </div>

                            <p className="text-sm text-gray-800 dark:text-gray-200">{q.text}</p>

                            {q.officialReply && (
                              <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 dark:border-emerald-900/50 dark:bg-emerald-950/30">
                                <p className="text-[11px] font-semibold text-emerald-900 dark:text-emerald-200 mb-0.5">
                                  Official Municipal Response
                                </p>
                                <p className="text-xs text-emerald-800 dark:text-emerald-300">
                                  {q.officialReply}
                                </p>
                              </div>
                            )}
                          </div>
                        </CardContent>
                      </Card>
                    )
                  })
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
