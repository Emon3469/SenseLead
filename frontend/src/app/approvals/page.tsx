'use client';

import * as React from 'react';
import { CheckCircle2, ShieldCheck, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { AppShell } from '@/components/layout/app-shell';
import { Badge, categoryBadgeVariant, policyBadgeVariant } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, EmptyState, Skeleton, Textarea } from '@/components/ui/primitives';
import { useAuth } from '@/components/providers/auth-provider';
import { api } from '@/lib/api';
import type { AiAnalysisRecord, LeadCategory } from '@/lib/types';
import { formatDateTime } from '@/lib/utils';

export default function ApprovalsPage() {
  const { refreshPendingCount } = useAuth();
  const [items, setItems] = React.useState<AiAnalysisRecord[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [notes, setNotes] = React.useState<Record<string, string>>({});
  const [actingId, setActingId] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listApprovals();
      setItems(res.data || []);
      await refreshPendingCount();
    } catch (err) {
      toast.error((err as Error).message || 'Failed to load approvals');
    } finally {
      setLoading(false);
    }
  }, [refreshPendingCount]);

  React.useEffect(() => {
    load();
  }, [load]);

  const decide = async (
    analysisId: string,
    action: 'approve' | 'edit' | 'deny',
    finalCategory?: LeadCategory,
  ) => {
    setActingId(analysisId);
    try {
      await api.decideApproval(analysisId, {
        action,
        finalCategory,
        note: notes[analysisId]?.trim() || undefined,
      });
      toast.success(
        action === 'approve'
          ? 'Verdict approved and applied'
          : action === 'edit'
            ? `Overridden to ${finalCategory} and applied`
            : 'Verdict denied; lead unchanged',
      );
      await load();
    } catch (err) {
      toast.error((err as Error).message || 'Decision failed');
    } finally {
      setActingId(null);
    }
  };

  return (
    <AppShell>
      <div className="mx-auto max-w-5xl space-y-5 p-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Human-in-the-Loop Approvals
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            Sparse records, high-impact Hot verdicts, score swings, and flagged content pause here
            before updating the lead. Every decision feeds the calibration report.
          </p>
        </div>

        {loading ? (
          <div className="space-y-3">
            <Skeleton className="h-40 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            icon={<ShieldCheck className="h-5 w-5" />}
            title="Approval queue is clear"
            description="No AI verdicts are waiting for human review right now."
          />
        ) : (
          <div className="space-y-4">
            {items.map((item) => {
              const id = item._id || item.id || '';
              const leadObj = typeof item.leadId === 'object' ? item.leadId : null;
              return (
                <Card key={id} className="p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="text-[15px] font-bold text-slate-900">
                        {leadObj?.name || 'Lead'}{' '}
                        <span className="font-normal text-slate-400">
                          {leadObj?.email ? `· ${leadObj.email}` : ''}
                        </span>
                      </h2>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {leadObj?.company || 'No company'} · Submitted {formatDateTime(item.createdAt)}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Badge variant={categoryBadgeVariant(item.category)}>
                        AI: {item.category || 'None'}
                      </Badge>
                      {item.policy && (
                        <Badge variant={policyBadgeVariant(item.policy.decision)}>
                          Policy: {item.policy.decision}
                        </Badge>
                      )}
                    </div>
                  </div>

                  {item.approvalReason && (
                    <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                      <strong>Why human review was required:</strong> {item.approvalReason}
                    </div>
                  )}

                  {item.summary && (
                    <p className="mt-3 text-[13px] text-slate-700">{item.summary}</p>
                  )}

                  <div className="mt-3">
                    <Textarea
                      rows={2}
                      placeholder="Optional reviewer note (recorded in audit trail)..."
                      value={notes[id] || ''}
                      onChange={(e) => setNotes((prev) => ({ ...prev, [id]: e.target.value }))}
                    />
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {item.category && (
                      <Button
                        size="sm"
                        variant="success"
                        disabled={actingId === id}
                        onClick={() => decide(id, 'approve')}
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" /> Approve ({item.category})
                      </Button>
                    )}
                    {(['Hot', 'Warm', 'Cold'] as const).map((cat) => (
                      <Button
                        key={cat}
                        size="sm"
                        variant="soft"
                        disabled={actingId === id}
                        onClick={() => decide(id, 'edit', cat)}
                      >
                        Override → {cat}
                      </Button>
                    ))}
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={actingId === id}
                      onClick={() => decide(id, 'deny')}
                    >
                      <XCircle className="h-3.5 w-3.5" /> Deny
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </AppShell>
  );
}
