'use client';

import * as React from 'react';
import { Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { AppShell } from '@/components/layout/app-shell';
import {
  Badge,
  categoryBadgeVariant,
  policyBadgeVariant,
} from '@/components/ui/badge';
import { Card, EmptyState, Select, Skeleton } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import type { AiAnalysisRecord } from '@/lib/types';
import { formatDateTime } from '@/lib/utils';

export default function AnalysesHistoryPage() {
  const [items, setItems] = React.useState<AiAnalysisRecord[]>([]);
  const [status, setStatus] = React.useState('');
  const [loading, setLoading] = React.useState(true);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listAnalyses({ limit: 50, status: status || undefined });
      setItems(res.data || []);
    } catch (err) {
      toast.error((err as Error).message || 'Failed to load analysis history');
    } finally {
      setLoading(false);
    }
  }, [status]);

  React.useEffect(() => {
    load();
  }, [load]);

  return (
    <AppShell>
      <div className="mx-auto max-w-6xl space-y-5 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">AI Analysis History</h1>
            <p className="text-xs text-slate-500">
              Complete audit log of every model call, policy refusal, guardrail flag, and HITL decision.
            </p>
          </div>
          <Select value={status} onChange={(e) => setStatus(e.target.value)} className="text-xs">
            <option value="">All Outcomes</option>
            <option value="completed">Completed</option>
            <option value="pending_approval">Pending Approval</option>
            <option value="rejected">Rejected</option>
            <option value="failed">Failed</option>
          </Select>
        </div>

        {loading ? (
          <Skeleton className="h-72 w-full" />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<Sparkles className="h-5 w-5" />}
            title="No AI analyses recorded yet"
            description="Run AI analysis from the Leads board or Contacts profile to populate the audit log."
          />
        ) : (
          <Card className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="border-b border-surface-border bg-surface-subtle text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3">Lead</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Category</th>
                  <th className="px-4 py-3">Policy</th>
                  <th className="px-4 py-3">Provider / Model</th>
                  <th className="px-4 py-3">Latency</th>
                  <th className="px-4 py-3">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-border">
                {items.map((item) => {
                  const leadObj = typeof item.leadId === 'object' ? item.leadId : null;
                  return (
                    <tr key={item._id} className="hover:bg-surface-subtle/60">
                      <td className="px-4 py-3">
                        <p className="font-semibold text-slate-900">{leadObj?.name || 'Lead'}</p>
                        <p className="text-xs text-slate-500">{leadObj?.email || ''}</p>
                      </td>
                      <td className="px-4 py-3">
                        <Badge
                          variant={
                            item.status === 'completed'
                              ? 'emerald'
                              : item.status === 'pending_approval'
                                ? 'amber'
                                : 'rose'
                          }
                        >
                          {item.status.replace('_', ' ')}
                        </Badge>
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant={categoryBadgeVariant(item.category)}>
                          {item.category || '—'}
                        </Badge>
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant={policyBadgeVariant(item.policy?.decision)}>
                          {item.policy?.decision || 'allow'}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {item.provider} / {item.model}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">{item.latencyMs}ms</td>
                      <td className="px-4 py-3 text-xs text-slate-500">
                        {formatDateTime(item.createdAt)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
