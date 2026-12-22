'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  BarChart3,
  Flame,
  ShieldCheck,
  Sparkles,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';
import { AppShell } from '@/components/layout/app-shell';
import {
  Badge,
  categoryBadgeVariant,
  freshnessBadgeVariant,
  statusBadgeVariant,
} from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Avatar, Card, Skeleton } from '@/components/ui/primitives';
import { useAuth } from '@/components/providers/auth-provider';
import { api, normalizeLeadId } from '@/lib/api';
import type { Lead, LeadStats } from '@/lib/types';

export default function DashboardPage() {
  const { pendingApprovalsCount } = useAuth();
  const [stats, setStats] = React.useState<LeadStats | null>(null);
  const [recentLeads, setRecentLeads] = React.useState<Lead[]>([]);
  const [loading, setLoading] = React.useState(true);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const [statsRes, leadsRes] = await Promise.all([
        api.leadStats(),
        api.listLeads({ limit: 8, sortBy: 'createdAt', sortOrder: 'desc' }),
      ]);
      setStats(statsRes.data);
      setRecentLeads(leadsRes.data || []);
    } catch (err) {
      toast.error((err as Error).message || 'Could not load dashboard');
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    load();
  }, [load]);

  const statCards = [
    {
      label: 'Total Leads',
      value: stats?.total ?? 0,
      icon: Users,
      tone: 'bg-sky-50 text-sky-600',
    },
    {
      label: 'Hot Leads',
      value: stats?.byCategory?.Hot ?? 0,
      icon: Flame,
      tone: 'bg-rose-50 text-rose-600',
    },
    {
      label: 'Enriched Records',
      value: stats?.enriched ?? 0,
      icon: Sparkles,
      tone: 'bg-emerald-50 text-emerald-600',
    },
    {
      label: 'Pending HITL Review',
      value: pendingApprovalsCount,
      icon: ShieldCheck,
      tone: 'bg-amber-50 text-amber-600',
    },
  ];

  return (
    <AppShell onLeadCreated={load}>
      <div className="mx-auto max-w-6xl space-y-6 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">RevOps Dashboard</h1>
            <p className="text-xs text-slate-500">
              Live overview of lead pipeline health, AI qualification, and human review workload.
            </p>
          </div>
          <div className="flex gap-2">
            <Link href="/calibration">
              <Button variant="outline" size="sm">
                <BarChart3 className="h-3.5 w-3.5" /> Calibration
              </Button>
            </Link>
            <Link href="/leads">
              <Button variant="primary" size="sm">
                Open Kanban Board <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </Link>
          </div>
        </div>

        {/* Stat Row */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {statCards.map(({ label, value, icon: Icon, tone }) => (
            <Card key={label} className="p-5">
              {loading ? (
                <Skeleton className="h-16 w-full" />
              ) : (
                <div className="flex items-start justify-between">
                  <div>
                    <p className="text-xs font-medium text-slate-500">{label}</p>
                    <p className="mt-1.5 text-3xl font-bold tracking-tight text-slate-900">{value}</p>
                  </div>
                  <div className={`flex h-9 w-9 items-center justify-center rounded-lg ${tone}`}>
                    <Icon className="h-4.5 w-4.5" />
                  </div>
                </div>
              )}
            </Card>
          ))}
        </div>

        {/* Status & Category Breakdown */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card className="p-5">
            <h2 className="mb-3 text-sm font-bold text-slate-900">Pipeline by Status</h2>
            <div className="space-y-3">
              {(['New', 'Contacted', 'Qualified', 'Closed'] as const).map((status) => {
                const count = stats?.byStatus?.[status] ?? 0;
                const pct = stats?.total ? Math.round((count / stats.total) * 100) : 0;
                return (
                  <div key={status} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <Badge variant={statusBadgeVariant(status)}>{status}</Badge>
                      <span className="font-semibold text-slate-700">
                        {count} ({pct}%)
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-surface-column">
                      <div
                        className="h-full rounded-full bg-brand transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>

          <Card className="p-5">
            <h2 className="mb-3 text-sm font-bold text-slate-900">AI Verdict Distribution</h2>
            <div className="space-y-3">
              {(['Hot', 'Warm', 'Cold'] as const).map((cat) => {
                const count = stats?.byCategory?.[cat] ?? 0;
                const pct = stats?.total ? Math.round((count / stats.total) * 100) : 0;
                const barTone =
                  cat === 'Hot' ? 'bg-rose-500' : cat === 'Warm' ? 'bg-amber-500' : 'bg-sky-500';
                return (
                  <div key={cat} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <Badge variant={categoryBadgeVariant(cat)}>{cat}</Badge>
                      <span className="font-semibold text-slate-700">
                        {count} ({pct}%)
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-surface-column">
                      <div className={`h-full rounded-full ${barTone} transition-all`} style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>

        {/* Recent Leads */}
        <Card className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-surface-border px-5 py-3.5">
            <h2 className="text-sm font-bold text-slate-900">Recent Leads</h2>
            <Link href="/contacts" className="text-xs font-semibold text-brand hover:underline">
              View all in Contacts →
            </Link>
          </div>
          <div className="divide-y divide-surface-border">
            {recentLeads.map((lead) => {
              const id = normalizeLeadId(lead);
              return (
                <Link
                  key={id}
                  href={`/contacts?id=${encodeURIComponent(id)}`}
                  className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-surface-subtle"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <Avatar name={lead.name} size="sm" />
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-semibold text-slate-900">{lead.name}</p>
                      <p className="truncate text-xs text-slate-500">
                        {lead.company || '—'} · {lead.email}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Badge variant={statusBadgeVariant(lead.status)}>{lead.status}</Badge>
                    <Badge variant={categoryBadgeVariant(lead.category)}>
                      {lead.category || 'Unscored'}
                    </Badge>
                    {lead.freshness?.score.freshness && lead.freshness.score.freshness !== 'unknown' && (
                      <Badge variant={freshnessBadgeVariant(lead.freshness.score.freshness)}>
                        {lead.freshness.score.freshness}
                      </Badge>
                    )}
                  </div>
                </Link>
              );
            })}
            {!loading && recentLeads.length === 0 && (
              <p className="px-5 py-8 text-center text-xs text-slate-400">
                No leads yet. Create your first lead from the Kanban board!
              </p>
            )}
          </div>
        </Card>
      </div>
    </AppShell>
  );
}
