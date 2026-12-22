'use client';

import * as React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { AnalyzeLeadResult, Lead } from '@/lib/types';
import {
  Badge,
  categoryBadgeVariant,
  freshnessBadgeVariant,
  policyBadgeVariant,
} from '@/components/ui/badge';

export function AiVerdictPanel({
  lead,
  analysis,
}: {
  lead: Lead;
  analysis?: AnalyzeLeadResult | null;
}) {
  const freshness = lead.freshness;

  return (
    <div className="space-y-4">
      {/* Score Freshness & Decay Card */}
      <div className="rounded-lg border border-surface-border bg-white p-4">
        <div className="mb-2 flex items-center justify-between">
          <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500">
            <Clock className="h-3.5 w-3.5" /> Score Freshness &amp; Standing
          </h4>
          <Badge variant={freshnessBadgeVariant(freshness?.score.freshness)}>
            {freshness?.score.freshness || 'unknown'}
          </Badge>
        </div>
        <div className="grid grid-cols-3 gap-3 text-xs">
          <div className="rounded-md bg-surface-subtle p-2.5">
            <span className="text-slate-500">Category</span>
            <div className="mt-1">
              <Badge variant={categoryBadgeVariant(lead.category)}>
                {lead.category || 'Unscored'}
              </Badge>
            </div>
          </div>
          <div className="rounded-md bg-surface-subtle p-2.5">
            <span className="text-slate-500">Age</span>
            <p className="mt-1 font-semibold text-slate-900">
              {freshness?.score.ageDays ?? 0} days
            </p>
          </div>
          <div className="rounded-md bg-surface-subtle p-2.5">
            <span className="text-slate-500">Decayed Score</span>
            <p className="mt-1 font-semibold text-slate-900">
              {freshness?.decayedScore != null ? freshness.decayedScore.toFixed(2) : '—'}
            </p>
          </div>
        </div>
        {freshness?.score.explanation && (
          <p className="mt-2.5 text-xs text-slate-600">{freshness.score.explanation}</p>
        )}
      </div>

      {/* Stored Summary if no live analysis run yet */}
      {!analysis && lead.summary && (
        <div className="rounded-lg border border-surface-border bg-white p-4">
          <h4 className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500">
            <Sparkles className="h-3.5 w-3.5 text-brand" /> Latest Saved Verdict
          </h4>
          <p className="text-[13px] text-slate-800">{lead.summary}</p>
          {lead.nextAction && (
            <p className="mt-2 rounded-md bg-brand-tint px-3 py-2 text-xs font-medium text-navy">
              Next action: {lead.nextAction}
            </p>
          )}
          {lead.reasons && lead.reasons.length > 0 && (
            <ul className="mt-2.5 list-disc space-y-1 pl-4 text-xs text-slate-600">
              {lead.reasons.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Rich Live Analysis Output */}
      {analysis && (
        <>
          <div className="rounded-lg border border-surface-border bg-white p-4">
            <div className="mb-2 flex items-center justify-between">
              <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500">
                <Sparkles className="h-3.5 w-3.5 text-brand" /> AI Qualification Verdict
              </h4>
              <div className="flex items-center gap-1.5">
                <Badge variant={categoryBadgeVariant(analysis.category)}>
                  {analysis.category || 'None'}
                </Badge>
                <Badge variant={analysis.outcome === 'completed' ? 'emerald' : analysis.outcome === 'pending_approval' ? 'amber' : 'rose'}>
                  {analysis.outcome.replace('_', ' ')}
                </Badge>
              </div>
            </div>

            {analysis.confidence != null && (
              <div className="mb-3">
                <div className="mb-1 flex justify-between text-[11px] text-slate-500">
                  <span>Model Confidence</span>
                  <span className="font-semibold text-slate-700">
                    {Math.round(analysis.confidence * 100)}%
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full bg-brand transition-all"
                    style={{ width: `${Math.min(100, Math.round(analysis.confidence * 100))}%` }}
                  />
                </div>
              </div>
            )}

            {analysis.summary && (
              <p className="text-[13px] leading-relaxed text-slate-800">{analysis.summary}</p>
            )}
            {analysis.nextAction && (
              <div className="mt-2.5 rounded-md border border-brand-border/60 bg-brand-tint px-3 py-2 text-xs font-medium text-navy">
                <strong>Recommended action:</strong> {analysis.nextAction}
              </div>
            )}
            {analysis.approvalReason && (
              <div className="mt-2.5 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                <span>{analysis.approvalReason}</span>
              </div>
            )}
          </div>

          {/* Ethical-Use Policy */}
          <div className="rounded-lg border border-surface-border bg-white p-4">
            <div className="mb-2 flex items-center justify-between">
              <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500">
                <Scale className="h-3.5 w-3.5" /> Ethical-Use Policy
              </h4>
              <Badge variant={policyBadgeVariant(analysis.policy.decision)}>
                {analysis.policy.decision.toUpperCase()}
              </Badge>
            </div>
            <p className="text-xs text-slate-600">
              {analysis.policy.reason || 'No policy clause was triggered; lead is eligible for scoring.'}
            </p>
            {analysis.policy.triggeredRules.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {analysis.policy.triggeredRules.map((rule) => (
                  <Badge key={rule} variant="rose">
                    {rule}
                  </Badge>
                ))}
              </div>
            )}
          </div>

          {/* Guardrails & Security */}
          <div className="rounded-lg border border-surface-border bg-white p-4">
            <h4 className="mb-2.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500">
              {analysis.guardrails.violations.length > 0 ? (
                <ShieldAlert className="h-3.5 w-3.5 text-rose-600" />
              ) : (
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
              )}
              Security &amp; Guardrail Checks
            </h4>
            <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
              {[
                { label: 'Schema Valid', ok: analysis.guardrails.schemaValid },
                { label: 'Confidence OK', ok: analysis.guardrails.confidenceOk },
                { label: 'RAG Grounded', ok: analysis.guardrails.grounded },
                { label: 'No Injection', ok: !analysis.guardrails.injectionDetected },
                { label: 'No PII Leak', ok: !analysis.guardrails.piiDetected },
                { label: 'Latency', text: `${analysis.latencyMs}ms` },
              ].map((item) => (
                <div
                  key={item.label}
                  className="flex items-center justify-between rounded-md bg-surface-subtle px-2.5 py-1.5"
                >
                  <span className="text-slate-600">{item.label}</span>
                  {'text' in item ? (
                    <span className="font-semibold text-slate-800">{item.text}</span>
                  ) : item.ok ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5 text-rose-600" />
                  )}
                </div>
              ))}
            </div>
            {analysis.guardrails.violations.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {analysis.guardrails.violations.map((v) => (
                  <Badge key={v} variant="rose">
                    {v}
                  </Badge>
                ))}
              </div>
            )}
          </div>

          {/* Data Quality, Email Hygiene & Evidence */}
          <div className="rounded-lg border border-surface-border bg-white p-4">
            <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
              Data Quality &amp; Evidence Provenance
            </h4>
            <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
              <div className="rounded-md bg-surface-subtle p-2">
                <span className="text-slate-500">Coverage</span>
                <p className="font-bold text-slate-900">
                  {analysis.dataQuality.coverage}% ({analysis.dataQuality.grade})
                </p>
              </div>
              <div className="rounded-md bg-surface-subtle p-2">
                <span className="text-slate-500">Email Hygiene</span>
                <p className="font-bold capitalize text-slate-900">
                  {analysis.dataQuality.emailQuality?.kind?.replace('_', ' ') || '—'}
                </p>
              </div>
              <div className="rounded-md bg-surface-subtle p-2">
                <span className="text-slate-500">Stated Evidence</span>
                <p className="font-bold text-slate-900">
                  {Math.round(analysis.evidence.statedRatio * 100)}%
                </p>
              </div>
              <div className="rounded-md bg-surface-subtle p-2">
                <span className="text-slate-500">Enriched</span>
                <p className="font-bold text-slate-900">
                  {Math.round(analysis.evidence.enrichedRatio * 100)}%
                </p>
              </div>
            </div>
            {analysis.dataQuality.emailQuality?.warning && (
              <p className="mt-2 text-xs text-amber-700">
                {analysis.dataQuality.emailQuality.warning}
              </p>
            )}
          </div>

          {/* BANT Signals */}
          {Object.values(analysis.signals).some(Boolean) && (
            <div className="rounded-lg border border-surface-border bg-white p-4">
              <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                BANT Signals Extracted
              </h4>
              <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                {(['budget', 'authority', 'need', 'timeline', 'fit'] as const).map((k) => (
                  <div key={k} className="rounded-md bg-surface-subtle px-3 py-2">
                    <span className="font-semibold uppercase text-slate-400">{k}</span>
                    <p className="mt-0.5 text-slate-800">{analysis.signals[k] || 'Unknown'}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
