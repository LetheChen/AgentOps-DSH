/**
 * AgentOps execution-evaluation panel: evidence-backed scores, pinned bindings,
 * source-outbox jobs, and knowledge revision review.
 *
 * @module @agentops/dsh-client/evaluation-panel
 */

import {
  Button,
  IconAgentPresetOutlineRegular,
  IconBranchOutlineRegular,
  IconDeliverDocRegular,
  IconChecklistOutlineRegular,
  IconClockOutlineRegular,
  IconDataOutlineRegular,
  IconGaugeOutlineRegular,
  IconInspectOutlineRegular,
  IconPlayOutlineRegular,
  IconRefreshOutlineRegular,
  IconSparkleRegular,
  IconWarningTriangleOutlineRegular,
  Input,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'

import {
  createEvaluationProposal,
  evaluateAttempt,
  EvaluationRequestError,
  EvaluationResponseError,
  loadEvaluationBindings,
  loadEvaluationJobs,
  loadEvaluationOverview,
  loadEvaluationProposals,
  loadEvaluationStandardPreview,
  loadEvaluationStandards,
  loadEvaluations,
  recordEvaluationPublication,
  relayEvaluationQueue,
  reviewEvaluationProposal,
  saveEvaluationBinding,
  type EvaluationBinding,
  type EvaluationJob,
  type EvaluationOverview,
  type EvaluationRecord,
  type EvaluationStandardPreview,
  type EvaluationStandardSummary,
  type KnowledgeRevisionProposal,
} from './evaluation-api.js'
import { loadAgentCatalog, type AgentCatalogEntry } from './agent-catalogue-api.js'
import { loadWorkflowCatalog, type WorkflowSummary } from './workflow-editor-api.js'
import type { EvaluationKey } from './evaluation-locales/index.js'

interface EvaluationPanelProps {
  readonly t: (key: EvaluationKey, vars?: Readonly<Record<string, string | number>>) => string
}

type EvaluationTab = 'overview' | 'standards' | 'bindings' | 'evaluations' | 'jobs' | 'proposals'

const TABS: readonly {
  readonly id: EvaluationTab
  readonly label: EvaluationKey
  readonly icon: ReactElement
}[] = [
  { id: 'overview', label: 'page.overview', icon: <IconDataOutlineRegular size={14} /> },
  { id: 'standards', label: 'page.standards', icon: <IconDeliverDocRegular size={14} /> },
  { id: 'evaluations', label: 'page.evaluations', icon: <IconChecklistOutlineRegular size={14} /> },
  { id: 'bindings', label: 'page.bindings', icon: <IconBranchOutlineRegular size={14} /> },
  { id: 'jobs', label: 'page.jobs', icon: <IconClockOutlineRegular size={14} /> },
  { id: 'proposals', label: 'page.proposals', icon: <IconSparkleRegular size={14} /> },
]

const DIMENSIONS: readonly {
  readonly key: keyof EvaluationRecord['scores']
  readonly label: EvaluationKey
  readonly tone: 'success' | 'info' | 'warning'
}[] = [
  { key: 'completion', label: 'page.dimensionCompletion', tone: 'success' },
  { key: 'stepCompliance', label: 'page.dimensionCompliance', tone: 'info' },
  { key: 'evidence', label: 'page.dimensionEvidence', tone: 'info' },
  { key: 'timeEfficiency', label: 'page.dimensionTime', tone: 'info' },
  { key: 'redundancy', label: 'page.dimensionRedundancy', tone: 'warning' },
]

export function EvaluationPanel({ t }: EvaluationPanelProps): ReactElement {
  const [tab, setTab] = useState<EvaluationTab>('overview')
  const [overview, setOverview] = useState<EvaluationOverview | null>(null)
  const [standards, setStandards] = useState<readonly EvaluationStandardSummary[]>([])
  const [evaluations, setEvaluations] = useState<readonly EvaluationRecord[]>([])
  const [bindings, setBindings] = useState<readonly EvaluationBinding[]>([])
  const [jobs, setJobs] = useState<readonly EvaluationJob[]>([])
  const [proposals, setProposals] = useState<readonly KnowledgeRevisionProposal[]>([])
  const [selectedStandard, setSelectedStandard] = useState('')
  const [bindingStandard, setBindingStandard] = useState('')
  const [bindingKind, setBindingKind] = useState<'agent' | 'workflow'>('workflow')
  const [bindingSubject, setBindingSubject] = useState('')
  const [bindingScope, setBindingScope] = useState('')
  const [agents, setAgents] = useState<readonly AgentCatalogEntry[]>([])
  const [workflows, setWorkflows] = useState<readonly WorkflowSummary[]>([])
  const [standardPreview, setStandardPreview] = useState<EvaluationStandardPreview | null>(null)
  const [previewingStandard, setPreviewingStandard] = useState('')
  const [targetDocumentId, setTargetDocumentId] = useState('')
  const [targetDocumentVersion, setTargetDocumentVersion] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const reload = useCallback(async (signal?: AbortSignal) => {
    setLoading(true)
    setError('')
    try {
      const [
        nextOverview,
        nextStandards,
        nextEvaluations,
        nextBindings,
        nextJobs,
        nextProposals,
        nextAgents,
        nextWorkflows,
      ] = await Promise.all([
        loadEvaluationOverview(signal),
        loadEvaluationStandards(signal),
        loadEvaluations(signal),
        loadEvaluationBindings(signal),
        loadEvaluationJobs(signal),
        loadEvaluationProposals(signal),
        loadAgentCatalog().catch(() => null),
        loadWorkflowCatalog().catch(() => null),
      ])
      setOverview(nextOverview)
      setStandards(nextStandards)
      setEvaluations(nextEvaluations)
      setBindings(nextBindings)
      setJobs(nextJobs)
      setProposals(nextProposals)
      setAgents(nextAgents?.entries ?? [])
      setWorkflows(nextWorkflows?.entries ?? [])
      const firstStandard = nextStandards[0] === undefined ? '' : `${nextStandards[0].id}@${nextStandards[0].version}`
      setSelectedStandard(current => current === '' ? firstStandard : current)
      setBindingStandard(current => current === '' ? firstStandard : current)
    } catch (reason) {
      if (!signal?.aborted) setError(messageOf(reason, t))
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }, [t])

  useEffect(() => {
    const controller = new AbortController()
    void reload(controller.signal)
    return () => { controller.abort() }
  }, [reload])

  const evaluate = async (attemptId: string): Promise<void> => {
    if (selectedStandard === '') return
    setBusy(`evaluate:${attemptId}`)
    setError('')
    setNotice('')
    try {
      const [standardId, versionText] = selectedStandard.split('@')
      const standardVersion = Number(versionText)
      if (standardId === undefined || !Number.isSafeInteger(standardVersion)) return
      await evaluateAttempt(attemptId, standardId, standardVersion)
      setNotice(t('page.evaluateDone'))
      await reload()
    } catch (reason) {
      setError(t('page.evaluateFailed', { message: messageOf(reason, t) }))
    } finally {
      setBusy('')
    }
  }
  const propose = async (evaluationId: string): Promise<void> => {
    setBusy(`proposal:${evaluationId}`)
    setError('')
    setNotice('')
    try {
      const expectedVersion = Number(targetDocumentVersion)
      if (targetDocumentId.trim() === '' || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) return
      await createEvaluationProposal(
        evaluationId,
        t('page.revisionTitle', { evaluationId }),
        targetDocumentId.trim(),
        expectedVersion,
      )
      setNotice(t('page.proposalCreated'))
      await reload()
    } catch (reason) {
      setError(t('page.evaluateFailed', { message: messageOf(reason, t) }))
    } finally {
      setBusy('')
    }
  }

  const review = async (proposalId: string, decision: 'approved' | 'rejected'): Promise<void> => {
    setBusy(`review:${proposalId}`)
    setError('')
    setNotice('')
    try {
      await reviewEvaluationProposal(proposalId, decision)
      setNotice(t('page.reviewDone'))
      await reload()
    } catch (reason) {
      setError(t('page.evaluateFailed', { message: messageOf(reason, t) }))
    } finally {
      setBusy('')
    }
  }

  const publish = async (proposalId: string): Promise<void> => {
    setBusy(`publish:${proposalId}`)
    setError('')
    setNotice('')
    try {
      await recordEvaluationPublication({ proposalId })
      setNotice(t('page.published'))
      await reload()
    } catch (reason) {
      setError(t('page.evaluateFailed', { message: messageOf(reason, t) }))
    } finally {
      setBusy('')
    }
  }

  const relay = async (): Promise<void> => {
    setBusy('relay')
    setError('')
    setNotice('')
    try {
      await relayEvaluationQueue()
      setNotice(t('page.relayDone'))
      await reload()
    } catch (reason) {
      setError(t('page.evaluateFailed', { message: messageOf(reason, t) }))
    } finally {
      setBusy('')
    }
  }

  const saveBinding = async (): Promise<void> => {
    const [standardId, versionText] = bindingStandard.split('@')
    const standardVersion = Number(versionText)
    if (standardId === undefined || !Number.isSafeInteger(standardVersion) || bindingSubject.trim() === '') return
    setBusy('binding')
    setError('')
    setNotice('')
    try {
      await saveEvaluationBinding({
        subjectKind: bindingKind,
        subjectId: bindingSubject.trim(),
        ...(bindingKind === 'agent' && bindingScope.trim() !== '' ? { scopeKey: bindingScope.trim() } : {}),
        standardId,
        standardVersion,
        enabled: true,
      })
      setNotice(t('page.bindingSaved'))
      setBindingScope('')
      await reload()
    } catch (reason) {
      setError(t('page.evaluateFailed', { message: messageOf(reason, t) }))
    } finally {
      setBusy('')
    }
  }

  const previewStandard = async (standard: EvaluationStandardSummary): Promise<void> => {
    const key = `${standard.id}@${standard.version}`
    setPreviewingStandard(key)
    setError('')
    try {
      setStandardPreview(await loadEvaluationStandardPreview(standard.id, standard.version))
    } catch (reason) {
      setError(t('page.evaluateFailed', { message: messageOf(reason, t) }))
    } finally {
      setPreviewingStandard('')
    }
  }
  const counts = useMemo(() => ({
    overview: overview?.evaluations ?? 0,
    standards: standards.length,
    evaluations: evaluations.length,
    bindings: bindings.length,
    jobs: jobs.length,
    proposals: proposals.length,
  }), [bindings.length, evaluations.length, jobs.length, overview?.evaluations, proposals.length, standards.length])

  const coverage = overview === null || overview.evaluations === 0
    ? null
    : Math.round((overview.scored / overview.evaluations) * 100)
  const queuePending = jobs.filter(job => job.status === 'queued' || job.status === 'running').length
  const queueAttention = jobs.filter(job => job.status === 'failed' || job.status === 'dead' || job.status === 'blocked').length
  const hasData = overview !== null

  return (
    <section className="agentops-surface ao-page ao-evaluation" aria-label={t('page.title')}>
      <header className="ao-page-header">
        <div className="ao-page-heading">
          <div className="ao-evaluation-eyebrow">{t('section.label')}</div>
          <h1 className="ao-page-title">{t('page.title')}</h1>
          <p className="ao-page-description">{t('page.description')}</p>
        </div>
        <div className="ao-page-actions">
          <label className="ao-evaluation-standard-picker">
            <span>{t('page.selectedStandard')}</span>
            <select
              value={selectedStandard}
              onChange={(event) => { setSelectedStandard(event.target.value) }}
              aria-label={t('page.standard')}
            >
              {standards.map(standard => (
                <option key={`${standard.id}@${standard.version}`} value={`${standard.id}@${standard.version}`}>
                  {standardLabel(standard)}
                </option>
              ))}
            </select>
          </label>
          <Button
            variant="outline"
            icon={<IconRefreshOutlineRegular size={16} />}
            disabled={loading || busy !== ''}
            onClick={() => { void reload() }}
          >
            {t('page.refresh')}
          </Button>
          <Button
            variant="primary"
            icon={<IconPlayOutlineRegular size={16} />}
            disabled={loading || busy !== ''}
            onClick={() => { void relay() }}
          >
            {t('page.relay')}
          </Button>
        </div>
      </header>

      <div className="ao-toolbar ao-evaluation-toolbar">
        <div className="ao-tabs" role="tablist" aria-label={t('page.title')}>
          {TABS.map(item => (
            <button
              key={item.id}
              type="button"
              role="tab"
              className="ao-tab"
              aria-selected={tab === item.id}
              onClick={() => { setTab(item.id) }}
            >
              {item.icon}
              {t(item.label)}
              <span className="ao-tab-count">{counts[item.id]}</span>
            </button>
          ))}
        </div>
        <div className="ao-evaluation-toolbar-note">
          <IconInspectOutlineRegular size={14} />
          <span>{t('page.flowDescription')}</span>
        </div>
      </div>

      {notice !== '' && (
        <div className="ao-feedback ao-feedback-success" role="status">
          {notice}
        </div>
      )}

      {error !== '' && !loading && hasData && (
        <div className="ao-feedback ao-feedback-warning" role="alert">
          <span>{error}</span>
          <Button variant="outline" size="sm" onClick={() => { void reload() }}>{t('page.retry')}</Button>
        </div>
      )}

      {loading && (
        <div className="ao-card ao-skeleton" role="status" aria-live="polite">
          <span className="ao-sr-only">{t('page.loading')}</span>
          <span className="ao-skeleton-row" aria-hidden="true" />
          <span className="ao-skeleton-row" aria-hidden="true" />
          <span className="ao-skeleton-row" aria-hidden="true" />
          <span className="ao-skeleton-row" aria-hidden="true" />
        </div>
      )}

      {!loading && !hasData && error !== '' && (
        <div className="ao-card ao-state ao-state-error ao-evaluation-empty-error" role="alert">
          <div className="ao-evaluation-empty-icon"><IconWarningTriangleOutlineRegular size={22} /></div>
          <strong>{t('page.loadFailed')}</strong>
          <p>{error}</p>
          {error === t('page.routeMissing') && <p className="ao-evaluation-empty-hint">{t('page.routeMissingHint')}</p>}
          <div className="ao-state-actions">
            <Button variant="outline" onClick={() => { void reload() }}>{t('page.retry')}</Button>
          </div>
        </div>
      )}
      {!loading && hasData && tab === 'overview' && (
        <div className="ao-evaluation-content">
          <section className="ao-evaluation-kpis" aria-label={t('page.overview')}>
            <Kpi
              label={t('page.average')}
              value={formatScore(overview.averageScore)}
              detail={t('page.lastUpdated', { time: formatTimestamp(overview.recent[0]?.finishedAt ?? overview.recent[0]?.startedAt) })}
              tone="primary"
              icon={<IconGaugeOutlineRegular size={17} />}
            />
            <Kpi
              label={t('page.coverage')}
              value={coverage ?? '—'}
              detail={`${overview.scored} / ${overview.evaluations}`}
              tone={coverage !== null && coverage >= 80 ? 'success' : 'warning'}
              icon={<IconChecklistOutlineRegular size={17} />}
            />
            <Kpi
              label={t('page.evidenceGaps')}
              value={overview.insufficient}
              detail={t('page.evaluations')}
              tone={overview.insufficient === 0 ? 'success' : 'warning'}
              icon={<IconInspectOutlineRegular size={17} />}
            />
            <Kpi
              label={t('page.queueHealth')}
              value={queuePending}
              detail={t('page.queueStats', { pending: queuePending, attention: queueAttention })}
              tone={queueAttention === 0 ? 'success' : 'warning'}
              icon={<IconClockOutlineRegular size={17} />}
            />
          </section>

          <div className="ao-evaluation-overview-grid">
            <section className="ao-card ao-evaluation-recent-card">
              <div className="ao-evaluation-card-heading">
                <div>
                  <h2>{t('page.candidates')}</h2>
                  <p>{t('page.recentSubtitle')}</p>
                </div>
                <Tag tone="neutral">{overview.recent.length}</Tag>
              </div>
              {overview.recent.length === 0
                ? (
                  <div className="ao-evaluation-empty">
                    <IconPlayOutlineRegular size={22} />
                    <strong>{t('page.noCandidates')}</strong>
                    <span>{t('page.noRecentRuns')}</span>
                  </div>
                )
                : (
                  <div className="ao-table-wrap">
                    <table className="ao-table ao-evaluation-table">
                      <thead>
                        <tr>
                          <th scope="col">{t('page.run')}</th>
                          <th scope="col">{t('page.status')}</th>
                          <th scope="col">{t('page.attempt')}</th>
                          <th scope="col"><span className="ao-sr-only">{t('page.actions')}</span></th>
                        </tr>
                      </thead>
                      <tbody>
                        {overview.recent.map(run => (
                          <tr key={run.runId}>
                            <td>
                              <div className="ao-primary-text">{run.workflowId}</div>
                              <div className="ao-mono ao-muted">{run.runId}</div>
                            </td>
                            <td><StatusPill status={run.status} t={t} /></td>
                            <td>
                              <div className="ao-mono">{run.attemptId ?? '—'}</div>
                              <div className="ao-note">{formatTimestamp(run.finishedAt ?? run.startedAt)}</div>
                            </td>
                            <td className="ao-evaluation-cell-action">
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={run.attemptId === undefined || selectedStandard === '' || busy === `evaluate:${run.attemptId}`}
                                onClick={() => { if (run.attemptId !== undefined) void evaluate(run.attemptId) }}
                              >
                                {t('page.evaluate')}
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
            </section>

            <aside className="ao-card ao-evaluation-flow-card">
              <div className="ao-evaluation-card-heading">
                <div>
                  <h2>{t('page.flowTitle')}</h2>
                  <p>{t('page.flowDescription')}</p>
                </div>
              </div>
              <ol className="ao-evaluation-flow">
                <FlowStep icon={<IconDeliverDocRegular size={15} />} title={t('page.flowStandard')} detail={t('page.flowStandardHint')} />
                <FlowStep icon={<IconPlayOutlineRegular size={15} />} title={t('page.flowAttempt')} detail={t('page.flowAttemptHint')} />
                <FlowStep icon={<IconInspectOutlineRegular size={15} />} title={t('page.flowEvidence')} detail={t('page.flowEvidenceHint')} />
                <FlowStep icon={<IconGaugeOutlineRegular size={15} />} title={t('page.flowScore')} detail={t('page.flowScoreHint')} />
                <FlowStep icon={<IconSparkleRegular size={15} />} title={t('page.flowRevision')} detail={t('page.flowRevisionHint')} />
              </ol>
            </aside>
          </div>
        </div>
      )}

      {!loading && hasData && tab === 'standards' && (
        <div className="ao-evaluation-content">
          <SectionIntro title={t('page.standards')} detail={t('page.standardsHint')} count={standards.length} />
          {standards.length === 0
            ? <EmptyState icon={<IconDeliverDocRegular size={22} />} title={t('page.noStandards')} />
            : (
              <div className="ao-evaluation-card-grid">
                {standards.map(standard => (
                  <article key={`${standard.id}@${standard.version}`} className="ao-card ao-evaluation-standard-card">
                    <div className="ao-evaluation-standard-top">
                      <div className="ao-evaluation-standard-icon"><IconDeliverDocRegular size={18} /></div>
                      <Tag tone="info">v{standard.version}</Tag>
                    </div>
                    <h3>{standardLabel(standard)}</h3>
                    <p>{standard.description ?? standard.taskFamily}</p>
                    <div className="ao-evaluation-standard-meta">
                      <span><IconAgentPresetOutlineRegular size={14} />{standard.appliesToAgents?.join('、') ?? standard.agentId ?? standard.taskFamily}</span>
                      <span><IconBranchOutlineRegular size={14} />{t('page.standardMeta', { taskFamily: standard.taskFamily, count: standard.variantCount })}</span>
                      {standard.manualDocumentId === undefined
                        ? null
                        : (
                          <span>
                            <IconDeliverDocRegular size={14} />
                            {standard.manualDocumentId}
                          </span>
                        )}
                    </div>
                    <div className="ao-evaluation-standard-actions">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={previewingStandard === `${standard.id}@${standard.version}`}
                        onClick={() => { void previewStandard(standard) }}
                      >
                        {t('page.previewStandard')}
                      </Button>
                    </div>
                  </article>
                ))}
              </div>
            )}
        </div>
      )}

      {standardPreview !== null && (
        <StandardPreview
          preview={standardPreview}
          t={t}
          onClose={() => { setStandardPreview(null) }}
        />
      )}
      {!loading && hasData && tab === 'bindings' && (
        <div className="ao-evaluation-content">
          <SectionIntro title={t('page.bindings')} detail={t('page.bindingsHint')} count={bindings.length} />
          <div className="ao-card ao-evaluation-form-card">
            <div className="ao-evaluation-binding-form">
              <label>
                <span>{t('page.subjectKind')}</span>
                <select value={bindingKind} onChange={(event) => { setBindingKind(event.target.value === 'agent' ? 'agent' : 'workflow') }}>
                  <option value="workflow">{t('page.workflow')}</option>
                  <option value="agent">{t('page.agent')}</option>
                </select>
              </label>
              <label>
                <span>{t('page.subjectId')}</span>
                <select
                  value={bindingSubject}
                  onChange={(event) => { setBindingSubject(event.target.value) }}
                  aria-label={t('page.subjectId')}
                >
                  <option value="">{t('page.selectSubject')}</option>
                  {bindingKind === 'agent'
                    ? agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name} · {agent.id}</option>)
                    : workflows.map(workflow => <option key={workflow.id} value={workflow.id}>{workflow.name} · {workflow.id}</option>)}
                </select>
              </label>
              {bindingKind === 'agent' && (
                <label>
                  <span>{t('page.scopeKey')}</span>
                  <select
                    value={bindingScope}
                    onChange={(event) => { setBindingScope(event.target.value) }}
                    aria-label={t('page.scopeKey')}
                  >
                    <option value="">{t('page.scopeAny')}</option>
                    {workflows.map(workflow => <option key={workflow.id} value={workflow.id}>{workflow.name} · {workflow.id}</option>)}
                  </select>
                </label>
              )}
              <label>
                <span>{t('page.standard')}</span>
                <select value={bindingStandard} onChange={(event) => { setBindingStandard(event.target.value) }} aria-label={t('page.standard')}>
                  {standards.map(standard => (
                    <option key={`${standard.id}@${standard.version}`} value={`${standard.id}@${standard.version}`}>
                      {standardLabel(standard)}
                    </option>
                  ))}
                </select>
              </label>
              <Button
                variant="primary"
                disabled={bindingSubject.trim() === '' || bindingStandard === '' || busy === 'binding'}
                onClick={() => { void saveBinding() }}
              >
                {t('page.saveBinding')}
              </Button>
            </div>
          </div>
          {bindings.length === 0
            ? <EmptyState icon={<IconBranchOutlineRegular size={22} />} title={t('page.noBindings')} />
            : (
              <div className="ao-card">
                <div className="ao-table-wrap">
                  <table className="ao-table">
                    <thead>
                      <tr>
                        <th scope="col">{t('page.subjectKind')}</th>
                        <th scope="col">{t('page.subjectId')}</th>
                        <th scope="col">{t('page.standard')}</th>
                        <th scope="col">{t('page.status')}</th>
                        <th scope="col">{t('page.updated')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bindings.map(binding => (
                        <tr key={binding.bindingId}>
                          <td><Tag tone="neutral">{binding.subjectKind === 'agent' ? t('page.agent') : t('page.workflow')}</Tag></td>
                          <td className="ao-primary-text">{binding.subjectId}</td>
                          <td>
                            <div className="ao-primary-text">{standardName(binding.standardId, binding.standardVersion, standards)}</div>
                            <div className="ao-note">
                              {binding.scopeKey === undefined ? t('page.scopeAny') : `${t('page.scopeKey')}: ${binding.scopeKey}`}
                            </div>
                          </td>
                          <td><Tag tone={binding.enabled ? 'success' : 'quiet'}>{binding.enabled ? t('page.enabled') : t('page.disabled')}</Tag></td>
                          <td className="ao-note">{formatTimestamp(binding.updatedAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
        </div>
      )}
      {!loading && hasData && tab === 'evaluations' && (
        <div className="ao-evaluation-content">
          <SectionIntro title={t('page.evaluations')} detail={t('page.evaluationsHint')} count={evaluations.length} />
          {evaluations.length === 0
            ? <EmptyState icon={<IconChecklistOutlineRegular size={22} />} title={t('page.noEvaluations')} />
            : (
              <div className="ao-evaluation-record-list">
                {evaluations.map(evaluation => (
                  <EvaluationCard
                    key={evaluation.evaluationId}
                    evaluation={evaluation}
                    standards={standards}
                    t={t}
                    busy={busy}
                    targetDocumentId={targetDocumentId}
                    targetDocumentVersion={targetDocumentVersion}
                    onTargetDocumentId={setTargetDocumentId}
                    onTargetDocumentVersion={setTargetDocumentVersion}
                    onPropose={propose}
                  />
                ))}
              </div>
            )}
        </div>
      )}

      {!loading && hasData && tab === 'jobs' && (
        <div className="ao-evaluation-content">
          <SectionIntro title={t('page.jobs')} detail={t('page.jobsHint')} count={jobs.length} />
          {jobs.length === 0
            ? <EmptyState icon={<IconClockOutlineRegular size={22} />} title={t('page.noJobs')} detail={t('page.queueEmptyHint')} />
            : (
              <div className="ao-card">
                <div className="ao-table-wrap">
                  <table className="ao-table">
                    <thead>
                      <tr>
                        <th scope="col">{t('page.jobId')}</th>
                        <th scope="col">{t('page.run')}</th>
                        <th scope="col">{t('page.standard')}</th>
                        <th scope="col">{t('page.status')}</th>
                        <th scope="col">{t('page.source')}</th>
                        <th scope="col">{t('page.updated')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {jobs.map(job => (
                        <tr key={job.jobId}>
                          <td>
                            <div className="ao-primary-text">{shortId(job.jobId)}</div>
                            <div className="ao-note">{t('page.attemptCount')}: {job.attempts}</div>
                          </td>
                          <td>
                            <div className="ao-primary-text">{job.runId}</div>
                            <div className="ao-mono ao-muted">{job.sourceAttemptId}</div>
                          </td>
                          <td>{job.standardId ?? '—'}</td>
                          <td>
                            <StatusPill status={job.status} t={t} />
                            {job.error !== undefined && <div className="ao-evaluation-row-error">{job.error}</div>}
                          </td>
                          <td>{job.sourceOutboxId === undefined ? <Tag tone="quiet">{t('page.manual')}</Tag> : <span className="ao-mono">{shortId(job.sourceOutboxId)}</span>}</td>
                          <td className="ao-note">{formatTimestamp(job.updatedAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
        </div>
      )}

      {!loading && hasData && tab === 'proposals' && (
        <div className="ao-evaluation-content">
          <SectionIntro title={t('page.proposals')} detail={t('page.proposalsHint')} count={proposals.length} />
          {proposals.length === 0
            ? <EmptyState icon={<IconSparkleRegular size={22} />} title={t('page.noProposals')} />
            : (
              <div className="ao-evaluation-record-list">
                {proposals.map(proposal => (
                  <article key={proposal.proposalId} className="ao-card ao-evaluation-proposal-card">
                    <div className="ao-evaluation-proposal-head">
                      <div>
                        <div className="ao-evaluation-proposal-title">
                          <h3>{proposal.title}</h3>
                          <ProposalStatus status={proposal.status} t={t} />
                        </div>
                        <div className="ao-note">
                          {t('page.target')}: {proposal.targetDocumentId ?? '—'}
                          {proposal.expectedDocumentVersion === undefined ? '' : `@v${proposal.expectedDocumentVersion}`}
                        </div>
                      </div>
                      <div className="ao-evaluation-actions">
                        {proposal.status === 'draft' && (
                          <>
                            <Button variant="outline" size="sm" disabled={busy === `review:${proposal.proposalId}`} onClick={() => { void review(proposal.proposalId, 'rejected') }}>{t('page.reject')}</Button>
                            <Button variant="primary" size="sm" disabled={busy === `review:${proposal.proposalId}`} onClick={() => { void review(proposal.proposalId, 'approved') }}>{t('page.approve')}</Button>
                          </>
                        )}
                        {proposal.status === 'approved' && proposal.targetDocumentId !== undefined && (
                          <Button variant="primary" size="sm" disabled={busy === `publish:${proposal.proposalId}`} onClick={() => { void publish(proposal.proposalId) }}>
                            {t('page.publish')}
                          </Button>
                        )}
                      </div>
                    </div>
                    <pre className="ao-evaluation-proposal">{proposal.content}</pre>
                  </article>
                ))}
              </div>
            )}
        </div>
      )}
    </section>
  )
}

function Kpi(props: {
  readonly label: string
  readonly value: string | number
  readonly suffix?: string
  readonly detail: string
  readonly tone: 'primary' | 'success' | 'warning'
  readonly icon: ReactElement
}): ReactElement {
  return (
    <article className={`ao-card ao-evaluation-kpi is-${props.tone}`}>
      <div className="ao-evaluation-kpi-head">
        <span>{props.label}</span>
        <span className="ao-evaluation-kpi-icon">{props.icon}</span>
      </div>
      <div className="ao-evaluation-kpi-value">
        {props.value}
        {props.suffix === undefined ? null : <small>{props.suffix}</small>}
      </div>
      <div className="ao-evaluation-kpi-detail">{props.detail}</div>
    </article>
  )
}

function FlowStep(props: {
  readonly icon: ReactElement
  readonly title: string
  readonly detail: string
}): ReactElement {
  return (
    <li>
      <span className="ao-evaluation-flow-icon">{props.icon}</span>
      <div>
        <strong>{props.title}</strong>
        <p>{props.detail}</p>
      </div>
    </li>
  )
}

function EvaluationCard(props: {
  readonly evaluation: EvaluationRecord
  readonly standards: readonly EvaluationStandardSummary[]
  readonly t: (key: EvaluationKey, vars?: Readonly<Record<string, string | number>>) => string
  readonly busy: string
  readonly targetDocumentId: string
  readonly targetDocumentVersion: string
  readonly onTargetDocumentId: (value: string) => void
  readonly onTargetDocumentVersion: (value: string) => void
  readonly onPropose: (evaluationId: string) => Promise<void>
}): ReactElement {
  const { evaluation, standards, t } = props
  return (
    <article className="ao-card ao-evaluation-record">
      <div className="ao-evaluation-record-head">
        <div className="ao-evaluation-record-identity">
          <div className="ao-evaluation-record-icon"><IconChecklistOutlineRegular size={18} /></div>
          <div>
            <div className="ao-evaluation-record-title">
              <h3>{standardName(evaluation.standardId, evaluation.standardVersion, standards)}</h3>
              <Tag tone="neutral">v{evaluation.standardVersion}</Tag>
              <EvaluationStatusTags evaluation={evaluation} t={t} />
            </div>
            <p>{t('page.recordMeta', { workflowId: evaluation.workflowId, attemptId: evaluation.attemptId })}</p>
            <div className="ao-evaluation-record-states">
              <span>{t('page.resultState')}: {resultLabel(evaluation.resultStatus, t)}</span>
              <span>{t('page.processState')}: {processLabel(evaluation.processStatus, t)}</span>
              <span>{t('page.standardState')}: {standardStatusLabel(evaluation.standardStatus, t)}</span>
              <span>{t('page.attribution')}: {attributionLabel(evaluation.failureAttribution, t)}</span>
            </div>
          </div>
        </div>
        <div className={`ao-evaluation-score ${scoreTone(evaluation.scores.overall)}`}>
          <span>{t('page.score')}</span>
          <strong>{evaluation.scores.overall ?? '—'}</strong>
          <small>{evaluation.scores.overall === null ? t('page.scoreUnavailable') : '/100'}</small>
        </div>
      </div>

      <div className="ao-evaluation-dimensions">
        {DIMENSIONS.map((dimension) => {
          const score = evaluation.scores[dimension.key]
          return (
            <div key={dimension.key} className="ao-evaluation-dimension">
              <div className="ao-evaluation-dimension-label">
                <span>{t(dimension.label)}</span>
                <strong>{score ?? '—'}</strong>
              </div>
              <div className="ao-evaluation-bar" aria-hidden="true">
                <span className={`is-${dimension.tone}`} style={{ width: `${score ?? 0}%` }} />
              </div>
            </div>
          )
        })}
      </div>

      <div className="ao-evaluation-record-meta">
        <span><IconChecklistOutlineRegular size={14} />{t('page.actionsMatched', { count: evaluation.matchedActions.length })}</span>
        <span><IconWarningTriangleOutlineRegular size={14} />{t('page.actionsMissing', { count: evaluation.missingActions.length })}</span>
        <span><IconBranchOutlineRegular size={14} />{t('page.actionsRedundant', { count: evaluation.redundantActions.length })}</span>
        <span><IconSparkleRegular size={14} />{t('page.findingsCount', { count: evaluation.findings.length })}</span>
        <span className="ao-evaluation-record-time"><IconClockOutlineRegular size={14} />{formatTimestamp(evaluation.evaluatedAt)}</span>
      </div>

      <div className="ao-evaluation-record-body">
        <div className="ao-evaluation-findings">
          <h4>{t('page.findings')}</h4>
          {evaluation.findings.length === 0
            ? <p className="ao-note">{t('page.noFindings')}</p>
            : (
              <ul>
                {evaluation.findings.map(finding => (
                  <li key={finding.id} className={`is-${finding.severity}`}>
                    <span className="ao-evaluation-finding-dot" aria-hidden="true" />
                    <span>{finding.message}</span>
                  </li>
                ))}
              </ul>
            )}
        </div>
        <div className="ao-evaluation-revision-form">
          <div className="ao-evaluation-revision-copy">
            <strong>{t('page.proposal')}</strong>
            <span>{t('page.proposalsHint')}</span>
          </div>
          <Input
            value={props.targetDocumentId}
            onChange={(event) => { props.onTargetDocumentId(event.target.value) }}
            placeholder={t('page.targetDocument')}
            aria-label={t('page.targetDocument')}
          />
          <Input
            type="number"
            min="1"
            value={props.targetDocumentVersion}
            onChange={(event) => { props.onTargetDocumentVersion(event.target.value) }}
            placeholder={t('page.targetVersion')}
            aria-label={t('page.targetVersion')}
          />
          <Button
            variant="outline"
            disabled={props.targetDocumentId.trim() === '' || props.targetDocumentVersion === '' || props.busy === `proposal:${evaluation.evaluationId}`}
            onClick={() => { void props.onPropose(evaluation.evaluationId) }}
          >
            {t('page.proposal')}
          </Button>
        </div>
      </div>
    </article>
  )
}

function StandardPreview(props: {
  readonly preview: EvaluationStandardPreview
  readonly t: (key: EvaluationKey, vars?: Readonly<Record<string, string | number>>) => string
  readonly onClose: () => void
}): ReactElement {
  const { standard } = props.preview
  return (
    <div className="ao-evaluation-preview-backdrop" role="presentation" onMouseDown={props.onClose}>
      <aside
        className="ao-card ao-evaluation-preview"
        role="dialog"
        aria-modal="true"
        aria-label={props.t('page.previewStandard')}
        onMouseDown={(event) => { event.stopPropagation() }}
      >
        <div className="ao-evaluation-preview-head">
          <div>
            <span className="ao-evaluation-eyebrow">{props.t('page.standardPreview')}</span>
            <h2>{standard.name ?? standard.taskFamily}</h2>
            <p>{standard.description ?? standard.taskFamily}</p>
          </div>
          <Button variant="outline" size="sm" onClick={props.onClose}>{props.t('page.close')}</Button>
        </div>
        <div className="ao-evaluation-preview-meta">
          <Tag tone="neutral">{props.t('page.version', { version: standard.version })}</Tag>
          {standard.manual === undefined
            ? null
            : <Tag tone="info">{props.t('page.manual')}: {standard.manual.documentId}{standard.manual.version === undefined ? '' : ` v${standard.manual.version}`}</Tag>}
          {standard.scoring === undefined
            ? <Tag tone="warning">{props.t('page.legacyScoring')}</Tag>
            : <Tag tone="success">{standard.scoring.totalPoints} {props.t('page.points')}</Tag>}
        </div>
        {standard.scoring === undefined ? null : (
          <>
            <div className="ao-evaluation-preview-section">
              <h3>{props.t('page.scoringDimensions')}</h3>
              <div className="ao-evaluation-preview-dimensions">
                {standard.scoring.dimensions.map(dimension => (
                  <div key={dimension.id}>
                    <span>{dimension.label ?? dimension.id}</span>
                    <strong>{dimension.maxPoints ?? dimension.weight}</strong>
                  </div>
                ))}
              </div>
              <p className="ao-note">
                {props.t('page.thresholds', {
                  minimum: standard.scoring.minimum,
                  target: standard.scoring.target,
                  excellent: standard.scoring.excellent,
                })}
              </p>
            </div>
            {standard.scoring.rules === undefined || standard.scoring.rules.length === 0 ? null : (
              <div className="ao-evaluation-preview-section">
                <h3>{props.t('page.rubricRules')}</h3>
                <ul className="ao-evaluation-preview-rules">
                  {standard.scoring.rules.map(rule => (
                    <li key={rule.id}>
                      <span>{rule.label}</span>
                      <code>{rule.condition}</code>
                      <Tag tone={rule.effect === 'deduct' ? 'warning' : 'neutral'}>
                        {rule.effect === 'deduct' ? '−' : '+'}{rule.points}
                      </Tag>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
        <div className="ao-evaluation-preview-section">
          <h3>{props.t('page.paths')}</h3>
          <div className="ao-evaluation-preview-variants">
            {standard.variants.map(variant => (
              <article key={variant.id}>
                <div className="ao-evaluation-preview-variant-head">
                  <strong>{variant.id}</strong>
                  {variant.default === true ? <Tag tone="info">{props.t('page.defaultPath')}</Tag> : null}
                </div>
                {variant.when === undefined ? null : (
                  <div className="ao-note">
                    {Object.entries(variant.when).map(([key, value]) => `${key}=${String(value)}`).join(' · ')}
                  </div>
                )}
                <ol>
                  {variant.steps.map(step => (
                    <li key={step.actionId}>
                      <span>{step.label ?? step.actionId}</span>
                      <span className="ao-note">
                        {step.hardGate === true ? props.t('page.hardGate') : ''}
                        {step.baselineMs === undefined ? '' : ` ${step.baselineMs}ms`}
                      </span>
                    </li>
                  ))}
                </ol>
              </article>
            ))}
          </div>
        </div>
      </aside>
    </div>
  )
}

function SectionIntro(props: {
  readonly title: string
  readonly detail: string
  readonly count: number
}): ReactElement {
  return (
    <div className="ao-evaluation-section-intro">
      <div>
        <h2>{props.title}</h2>
        <p>{props.detail}</p>
      </div>
      <Tag tone="neutral">{props.count}</Tag>
    </div>
  )
}

function EmptyState(props: {
  readonly icon: ReactElement
  readonly title: string
  readonly detail?: string
}): ReactElement {
  return (
    <div className="ao-card ao-evaluation-empty">
      <span className="ao-evaluation-empty-icon">{props.icon}</span>
      <strong>{props.title}</strong>
      {props.detail === undefined ? null : <span>{props.detail}</span>}
    </div>
  )
}

function StatusPill(props: {
  readonly status: string
  readonly t: (key: EvaluationKey, vars?: Readonly<Record<string, string | number>>) => string
}): ReactElement {
  const { status } = props
  const tone = status === 'completed' || status === 'scored'
    ? 'success'
    : status === 'failed' || status === 'dead' || status === 'blocked'
      ? 'danger'
      : status === 'running' || status === 'insufficient'
        ? 'warning'
        : 'neutral'
  return <Tag tone={tone}>{statusLabel(status, props.t)}</Tag>
}

function EvaluationStatusTags(props: {
  readonly evaluation: EvaluationRecord
  readonly t: (key: EvaluationKey) => string
}): ReactElement {
  if (props.evaluation.status === 'blocked_dependency') return <Tag tone="warning">{props.t('page.status.blockedDependency')}</Tag>
  if (props.evaluation.status === 'insufficient_evidence') return <Tag tone="warning">{props.t('page.insufficient')}</Tag>
  return <Tag tone="success">{props.t('page.scored')}</Tag>
}

function resultLabel(status: EvaluationRecord['resultStatus'], t: (key: EvaluationKey) => string): string {
  switch (status) {
    case 'verified': return t('page.result.verified')
    case 'partial': return t('page.result.partial')
    case 'failed': return t('page.result.failed')
    case 'unverified': return t('page.result.unverified')
  }
}

function processLabel(status: EvaluationRecord['processStatus'], t: (key: EvaluationKey) => string): string {
  switch (status) {
    case 'conformed': return t('page.process.conformed')
    case 'deviated': return t('page.process.deviated')
    case 'alternative_path': return t('page.process.alternative')
    case 'insufficient_evidence': return t('page.process.insufficient')
  }
}

function standardStatusLabel(status: EvaluationRecord['standardStatus'], t: (key: EvaluationKey) => string): string {
  switch (status) {
    case 'valid': return t('page.standardState.valid')
    case 'disputed': return t('page.standardState.disputed')
    case 'needs_revision': return t('page.standardState.needsRevision')
  }
}

function attributionLabel(status: EvaluationRecord['failureAttribution'], t: (key: EvaluationKey) => string): string {
  switch (status) {
    case 'agent_deviation': return t('page.attribution.agent')
    case 'standard_defect': return t('page.attribution.standard')
    case 'manual_defect': return t('page.attribution.manual')
    case 'environment_variance': return t('page.attribution.environment')
    case 'evidence_gap': return t('page.attribution.evidence')
    case 'dependency_failure': return t('page.attribution.dependency')
    case 'unknown': return t('page.attribution.unknown')
  }
}
function ProposalStatus(props: {
  readonly status: KnowledgeRevisionProposal['status']
  readonly t: (key: EvaluationKey, vars?: Readonly<Record<string, string | number>>) => string
}): ReactElement {
  if (props.status === 'draft') return <Tag tone="warning">{props.t('page.draft')}</Tag>
  if (props.status === 'approved') return <Tag tone="success">{props.t('page.approved')}</Tag>
  return <Tag tone="quiet">{props.t('page.rejected')}</Tag>
}

function messageOf(
  value: unknown,
  t: (key: EvaluationKey, vars?: Readonly<Record<string, string | number>>) => string,
): string {
  if (value instanceof EvaluationRequestError) {
    if (value.status === 404) return t('page.routeMissing')
    return value.message
  }
  if (value instanceof EvaluationResponseError) return t('page.responseInvalid')
  return value instanceof Error ? value.message : String(value)
}

function formatScore(value: number | null): string {
  return value === null ? '—' : value.toFixed(2)
}

function formatTimestamp(value: string | undefined): string {
  if (value === undefined || value === '') return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function statusLabel(status: string, t: (key: EvaluationKey) => string): string {
  switch (status) {
    case 'completed': return t('page.status.completed')
    case 'failed': return t('page.status.failed')
    case 'running': return t('page.status.running')
    case 'queued': return t('page.status.queued')
    case 'blocked': return t('page.status.blocked')
    case 'dead': return t('page.status.dead')
    case 'insufficient': return t('page.status.insufficient')
    case 'scored': return t('page.status.scored')
    case 'cancelled': return t('page.status.cancelled')
    default: return t('page.status.unknown')
  }
}

function standardLabel(standard: EvaluationStandardSummary): string {
  return standard.name ?? standard.taskFamily
}

function standardName(
  standardId: string,
  standardVersion: number,
  standards: readonly EvaluationStandardSummary[],
): string {
  const standard = standards.find(item => item.id === standardId && item.version === standardVersion)
  return standard === undefined ? standardId : standardLabel(standard)
}

function shortId(value: string): string {
  return value.length <= 20 ? value : `${value.slice(0, 10)}…${value.slice(-6)}`
}

function scoreTone(score: number | null): string {
  if (score === null) return 'is-neutral'
  if (score >= 85) return 'is-success'
  if (score >= 60) return 'is-warning'
  return 'is-danger'
}

/** @param props - icon size. @returns evaluation-center glyph. */
export function EvaluationIcon({ size = 16 }: { readonly size?: number }): ReactElement {
  return <IconGaugeOutlineRegular size={size} />
}
