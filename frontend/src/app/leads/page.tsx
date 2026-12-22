'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  ArrowUpDown,
  Columns3,
  Download,
  ExternalLink,
  Filter,
  List,
  Mail,
  MoreVertical,
  Pencil,
  Phone,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { AppShell } from '@/components/layout/app-shell';
import { LeadModal } from '@/components/leads/lead-modal';
import {
  Badge,
  categoryBadgeVariant,
  freshnessBadgeVariant,
  statusBadgeVariant,
} from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Avatar, Input, Select, Skeleton } from '@/components/ui/primitives';
import { useAuth } from '@/components/providers/auth-provider';
import { api, normalizeLeadId } from '@/lib/api';
import type { Lead, LeadCategory, LeadStatus } from '@/lib/types';
import { cn, downloadCsv } from '@/lib/utils';

type SmartView =
  | 'my_leads'
  | 'new'
  | 'contacted'
  | 'qualified'
  | 'closed'
  | 'hot'
  | 'warm'
  | 'cold'
  | 'stale'
  | 'unscored';

const SMART_VIEWS: Array<{ id: SmartView; label: string }> = [
  { id: 'my_leads', label: 'My leads' },
  { id: 'new', label: 'New leads' },
  { id: 'contacted', label: 'Contacted' },
  { id: 'qualified', label: 'Qualified' },
  { id: 'closed', label: 'Closed' },
  { id: 'hot', label: 'Hot leads' },
  { id: 'warm', label: 'Warm leads' },
  { id: 'cold', label: 'Cold leads' },
  { id: 'stale', label: 'Stale scores' },
  { id: 'unscored', label: 'Needs AI scoring' },
];

const COLUMNS: Array<{ status: LeadStatus; label: string; countVariant: 'blue' | 'indigo' | 'emerald' | 'rose' }> = [
  { status: 'New', label: 'New', countVariant: 'blue' },
  { status: 'Contacted', label: 'Contacted', countVariant: 'indigo' },
  { status: 'Qualified', label: 'Qualified', countVariant: 'emerald' },
  { status: 'Closed', label: 'Closed', countVariant: 'rose' },
];

export default function LeadsBoardPage() {
  const { refreshPendingCount } = useAuth();
  const [leads, setLeads] = React.useState<Lead[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [smartView, setSmartView] = React.useState<SmartView>('my_leads');
  const [viewMode, setViewMode] = React.useState<'kanban' | 'table'>('kanban');
  const [search, setSearch] = React.useState('');
  const [showFilters, setShowFilters] = React.useState(false);
  const [categoryFilter, setCategoryFilter] = React.useState<LeadCategory | ''>('');
  const [sortBy, setSortBy] = React.useState<'createdAt' | 'name' | 'score' | 'confidence'>('createdAt');
  const [analyzingId, setAnalyzingId] = React.useState<string | null>(null);
  const [modalOpen, setModalOpen] = React.useState(false);
  const [editingLead, setEditingLead] = React.useState<Lead | null>(null);
  const [defaultStatus, setDefaultStatus] = React.useState<LeadStatus>('New');
  const [openMenuId, setOpenMenuId] = React.useState<string | null>(null);
  const [dragLeadId, setDragLeadId] = React.useState<string | null>(null);

  const loadLeads = React.useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listLeads({ limit: 100, sortBy, sortOrder: sortBy === 'name' ? 'asc' : 'desc' });
      setLeads(res.data || []);
    } catch (err) {
      toast.error((err as Error).message || 'Failed to load leads');
    } finally {
      setLoading(false);
    }
  }, [sortBy]);

  React.useEffect(() => {
    loadLeads();
  }, [loadLeads]);

  const filteredLeads = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return leads.filter((lead) => {
      if (smartView === 'new' && lead.status !== 'New') return false;
      if (smartView === 'contacted' && lead.status !== 'Contacted') return false;
      if (smartView === 'qualified' && lead.status !== 'Qualified') return false;
      if (smartView === 'closed' && lead.status !== 'Closed') return false;
      if (smartView === 'hot' && lead.category !== 'Hot') return false;
      if (smartView === 'warm' && lead.category !== 'Warm') return false;
      if (smartView === 'cold' && lead.category !== 'Cold') return false;
      if (smartView === 'stale' && lead.freshness?.score.freshness !== 'stale') return false;
      if (smartView === 'unscored' && lead.category) return false;
      if (categoryFilter && lead.category !== categoryFilter) return false;
      if (q) {
        const hay = `${lead.name} ${lead.email} ${lead.company || ''} ${lead.title || ''} ${lead.message || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [leads, smartView, categoryFilter, search]);

  const handleAnalyze = async (lead: Lead) => {
    const id = normalizeLeadId(lead);
    setAnalyzingId(id);
    try {
      const res = await api.analyzeLead(id);
      if (res.data.outcome === 'pending_approval') {
        toast.warning(`Queued for HITL review: ${res.data.approvalReason || 'Confirmation required'}`);
      } else if (res.data.outcome === 'rejected') {
        toast.error(`Blocked by policy: ${res.data.policy.triggeredRules.join(', ') || 'Safety check'}`);
      } else {
        toast.success(`AI scored ${lead.name} → ${res.data.category || 'Done'}`);
      }
      await Promise.all([loadLeads(), refreshPendingCount()]);
    } catch (err) {
      toast.error((err as Error).message || 'AI analysis failed');
    } finally {
      setAnalyzingId(null);
    }
  };

  const handleStatusMove = async (leadId: string, nextStatus: LeadStatus) => {
    const target = leads.find((l) => normalizeLeadId(l) === leadId);
    if (!target || target.status === nextStatus) return;
    try {
      await api.updateLeadStatus(leadId, nextStatus);
      toast.success(`Moved ${target.name} to ${nextStatus}`);
      await loadLeads();
    } catch (err) {
      toast.error((err as Error).message || 'Invalid status transition');
    }
  };

  const handleDelete = async (lead: Lead) => {
    if (!confirm(`Soft-delete "${lead.name}"? Audit history is preserved.`)) return;
    try {
      await api.deleteLead(normalizeLeadId(lead));
      toast.success('Lead moved to recycle bin');
      await loadLeads();
    } catch (err) {
      toast.error((err as Error).message || 'Could not delete lead');
    }
  };

  const handleExport = () => {
    downloadCsv(
      'senselead-leads.csv',
      filteredLeads.map((l) => ({
        Name: l.name,
        Email: l.email,
        Phone: l.phone || '',
        Company: l.company || '',
        Title: l.title || '',
        Status: l.status,
        Category: l.category || '',
        Confidence: l.confidence != null ? Math.round(l.confidence * 100) : '',
        Freshness: l.freshness?.score.freshness || 'unknown',
      })),
    );
    toast.success(`Exported ${filteredLeads.length} leads to CSV`);
  };

  return (
    <AppShell onLeadCreated={loadLeads}>
      <div className="flex h-full min-h-[calc(100vh-56px)]">
        {/* Secondary Smart-Views Sidebar (exact Salessage style) */}
        <aside className="hidden w-52 shrink-0 border-r border-surface-border bg-white py-3 lg:block">
          <nav className="space-y-0.5">
            {SMART_VIEWS.map((view) => {
              const active = smartView === view.id;
              return (
                <button
                  key={view.id}
                  type="button"
                  onClick={() => setSmartView(view.id)}
                  className={cn(
                    'relative flex w-full items-center justify-between px-4 py-2 text-left text-[13px] transition-colors',
                    active
                      ? 'bg-brand-soft font-semibold text-brand'
                      : 'text-slate-600 hover:bg-surface-subtle hover:text-slate-900',
                  )}
                >
                  <span>{view.label}</span>
                  {active && (
                    <span className="absolute bottom-0 right-0 top-0 w-[3px] rounded-l bg-brand" />
                  )}
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Main Content Canvas */}
        <div className="flex min-w-0 flex-1 flex-col bg-white">
          {/* Header Row */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-6 pb-3 pt-5">
            <div>
              <h1 className="text-[22px] font-bold tracking-tight text-slate-900">
                {filteredLeads.length} {filteredLeads.length === 1 ? 'lead' : 'leads'}
              </h1>
            </div>
            <div className="hidden items-center gap-2 rounded-lg border border-surface-border bg-white px-3 py-1.5 text-xs text-slate-600 shadow-card sm:flex">
              <span className="text-slate-400">Powered by:</span>
              <span className="font-semibold text-slate-800">Hunter</span>
              <span className="text-slate-300">·</span>
              <span className="font-semibold text-rose-600">Redis</span>
              <span className="text-slate-300">·</span>
              <span className="font-semibold text-brand">Guardrailed AI</span>
            </div>
          </div>

          {/* Action Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-surface-border px-6 pb-4">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant={showFilters ? 'soft' : 'outline'}
                size="sm"
                onClick={() => setShowFilters((v) => !v)}
              >
                <Filter className="h-3.5 w-3.5" /> Filter
              </Button>

              <div className="relative flex items-center">
                <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-400" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search leads..."
                  className="h-8 w-48 pl-8 text-xs sm:w-56"
                />
              </div>

              <div className="flex items-center gap-1">
                <ArrowUpDown className="h-3.5 w-3.5 text-slate-400" />
                <Select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                  className="h-8 text-xs"
                >
                  <option value="createdAt">Newest first</option>
                  <option value="name">Name A–Z</option>
                  <option value="score">AI Score</option>
                  <option value="confidence">Confidence</option>
                </Select>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className="flex items-center rounded-md border border-surface-border bg-white p-0.5">
                <button
                  type="button"
                  onClick={() => setViewMode('table')}
                  title="Table view"
                  className={cn(
                    'rounded p-1.5 transition-colors',
                    viewMode === 'table'
                      ? 'bg-surface-hover text-slate-900'
                      : 'text-slate-400 hover:text-slate-700',
                  )}
                >
                  <List className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('kanban')}
                  title="Kanban board view"
                  className={cn(
                    'rounded p-1.5 transition-colors',
                    viewMode === 'kanban'
                      ? 'bg-surface-hover text-slate-900'
                      : 'text-slate-400 hover:text-slate-700',
                  )}
                >
                  <Columns3 className="h-3.5 w-3.5" />
                </button>
              </div>

              <Button variant="outline" size="sm" onClick={handleExport}>
                <Download className="h-3.5 w-3.5" /> Export
              </Button>

              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setEditingLead(null);
                  setDefaultStatus('New');
                  setModalOpen(true);
                }}
              >
                <Plus className="h-3.5 w-3.5" /> Create lead
              </Button>
            </div>
          </div>

          {showFilters && (
            <div className="flex flex-wrap items-center gap-3 border-b border-surface-border bg-surface-subtle px-6 py-2.5 text-xs">
              <span className="font-semibold text-slate-600">AI Category:</span>
              {(['', 'Hot', 'Warm', 'Cold'] as const).map((cat) => (
                <button
                  key={cat || 'all'}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className={cn(
                    'rounded-full border px-2.5 py-0.5 font-medium transition-colors',
                    categoryFilter === cat
                      ? 'border-brand bg-brand-soft text-brand'
                      : 'border-surface-border bg-white text-slate-600 hover:bg-surface-hover',
                  )}
                >
                  {cat || 'All'}
                </button>
              ))}
              {categoryFilter && (
                <button
                  type="button"
                  onClick={() => setCategoryFilter('')}
                  className="ml-auto font-semibold text-brand hover:underline"
                >
                  Clear filters
                </button>
              )}
            </div>
          )}

          {/* Board / Table Body */}
          <div className="flex-1 overflow-auto p-5">
            {loading ? (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-80 w-full rounded-lg" />
                ))}
              </div>
            ) : viewMode === 'kanban' ? (
              <div className="grid min-w-[920px] grid-cols-4 gap-4">
                {COLUMNS.map((col) => {
                  const colLeads = filteredLeads.filter((l) => l.status === col.status);
                  return (
                    <section
                      key={col.status}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={() => {
                        if (dragLeadId) {
                          handleStatusMove(dragLeadId, col.status);
                          setDragLeadId(null);
                        }
                      }}
                      className="flex flex-col rounded-lg bg-surface-column p-3"
                    >
                      <div className="mb-3 flex items-center gap-2 px-0.5">
                        <h2 className="text-[14px] font-bold text-slate-800">{col.label}</h2>
                        <Badge variant={col.countVariant}>{colLeads.length}</Badge>
                      </div>

                      <Button
                        variant="soft"
                        size="sm"
                        className="mb-3 w-full justify-center"
                        onClick={() => {
                          setEditingLead(null);
                          setDefaultStatus(col.status);
                          setModalOpen(true);
                        }}
                      >
                        <Plus className="h-3.5 w-3.5" /> Add leads
                      </Button>

                      <div className="space-y-2.5">
                        {colLeads.map((lead) => {
                          const id = normalizeLeadId(lead);
                          return (
                            <article
                              key={id}
                              draggable
                              onDragStart={() => setDragLeadId(id)}
                              className="group relative rounded-lg border border-surface-border bg-white p-3.5 shadow-card transition-shadow hover:shadow-card-hover"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <Link
                                  href={`/contacts?id=${encodeURIComponent(id)}`}
                                  className="flex min-w-0 items-center gap-2.5"
                                >
                                  <Avatar name={lead.name} size="sm" />
                                  <div className="min-w-0">
                                    <p className="truncate text-[13px] font-semibold text-slate-900 group-hover:text-brand">
                                      {lead.name}
                                    </p>
                                    <p className="truncate text-[11px] text-slate-500">
                                      {lead.company || lead.title || '—'}
                                    </p>
                                  </div>
                                </Link>

                                <div className="relative">
                                  <button
                                    type="button"
                                    onClick={() => setOpenMenuId(openMenuId === id ? null : id)}
                                    className="rounded p-1 text-slate-400 hover:bg-surface-hover hover:text-slate-700"
                                    aria-label="Lead actions"
                                  >
                                    <MoreVertical className="h-3.5 w-3.5" />
                                  </button>
                                  {openMenuId === id && (
                                    <div
                                      className="absolute right-0 top-7 z-20 w-40 rounded-lg border border-surface-border bg-white py-1 shadow-modal"
                                      onMouseLeave={() => setOpenMenuId(null)}
                                    >
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenMenuId(null);
                                          setEditingLead(lead);
                                          setModalOpen(true);
                                        }}
                                        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-700 hover:bg-surface-subtle"
                                      >
                                        <Pencil className="h-3.5 w-3.5" /> Edit lead
                                      </button>
                                      <Link
                                        href={`/contacts?id=${encodeURIComponent(id)}`}
                                        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-700 hover:bg-surface-subtle"
                                      >
                                        <ExternalLink className="h-3.5 w-3.5" /> Open profile
                                      </Link>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenMenuId(null);
                                          handleDelete(lead);
                                        }}
                                        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-rose-600 hover:bg-rose-50"
                                      >
                                        <Trash2 className="h-3.5 w-3.5" /> Delete
                                      </button>
                                    </div>
                                  )}
                                </div>
                              </div>

                              <div className="mt-2.5 space-y-1 text-[11.5px] text-slate-500">
                                <div className="flex items-center gap-1.5 truncate">
                                  <Phone className="h-3 w-3 shrink-0 text-slate-400" />
                                  <span className="truncate">{lead.phone || 'No phone'}</span>
                                </div>
                                <div className="flex items-center gap-1.5 truncate">
                                  <Mail className="h-3 w-3 shrink-0 text-slate-400" />
                                  <span className="truncate">{lead.email}</span>
                                </div>
                              </div>

                              <div className="mt-2.5 flex flex-wrap items-center gap-1">
                                <Badge variant={categoryBadgeVariant(lead.category)}>
                                  {lead.category || 'Unscored'}
                                </Badge>
                                {lead.freshness && lead.freshness.score.freshness !== 'unknown' && (
                                  <Badge variant={freshnessBadgeVariant(lead.freshness.score.freshness)}>
                                    {lead.freshness.score.freshness}
                                  </Badge>
                                )}
                              </div>

                              <div className="mt-3 flex items-center justify-between border-t border-surface-border pt-2.5">
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={analyzingId === id}
                                    onClick={() => handleAnalyze(lead)}
                                    title="Run guarded AI analysis"
                                    className="flex h-7 w-7 items-center justify-center rounded-full border border-surface-border text-brand transition-colors hover:border-brand-border hover:bg-brand-tint disabled:opacity-50"
                                  >
                                    <Sparkles className={cn('h-3.5 w-3.5', analyzingId === id && 'animate-spin')} />
                                  </button>
                                  <Link
                                    href={`/contacts?id=${encodeURIComponent(id)}`}
                                    title="Open full profile"
                                    className="flex h-7 w-7 items-center justify-center rounded-full border border-surface-border text-slate-500 hover:bg-surface-subtle hover:text-slate-800"
                                  >
                                    <ExternalLink className="h-3.5 w-3.5" />
                                  </Link>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingLead(lead);
                                      setModalOpen(true);
                                    }}
                                    title="Edit lead"
                                    className="flex h-7 w-7 items-center justify-center rounded-full border border-surface-border text-slate-500 hover:bg-surface-subtle hover:text-slate-800"
                                  >
                                    <Pencil className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                                {lead.confidence != null && (
                                  <span className="text-[11px] font-semibold text-slate-500">
                                    {Math.round(lead.confidence * 100)}% conf
                                  </span>
                                )}
                              </div>
                            </article>
                          );
                        })}

                        {colLeads.length === 0 && (
                          <p className="rounded-md border border-dashed border-slate-200 px-3 py-6 text-center text-xs text-slate-400">
                            No leads here
                          </p>
                        )}
                      </div>
                    </section>
                  );
                })}
              </div>
            ) : (
              /* Table View */
              <div className="overflow-x-auto rounded-lg border border-surface-border bg-white shadow-card">
                <table className="w-full text-left text-[13px]">
                  <thead className="border-b border-surface-border bg-surface-subtle text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-4 py-3">Lead</th>
                      <th className="px-4 py-3">Company</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">AI Verdict</th>
                      <th className="px-4 py-3">Freshness</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-surface-border">
                    {filteredLeads.map((lead) => {
                      const id = normalizeLeadId(lead);
                      return (
                        <tr key={id} className="hover:bg-surface-subtle/70">
                          <td className="px-4 py-3">
                            <Link
                              href={`/contacts?id=${encodeURIComponent(id)}`}
                              className="flex items-center gap-2.5"
                            >
                              <Avatar name={lead.name} size="sm" />
                              <div>
                                <p className="font-semibold text-slate-900 hover:text-brand">
                                  {lead.name}
                                </p>
                                <p className="text-xs text-slate-500">{lead.email}</p>
                              </div>
                            </Link>
                          </td>
                          <td className="px-4 py-3 text-slate-600">{lead.company || '—'}</td>
                          <td className="px-4 py-3">
                            <Badge variant={statusBadgeVariant(lead.status)}>{lead.status}</Badge>
                          </td>
                          <td className="px-4 py-3">
                            <Badge variant={categoryBadgeVariant(lead.category)}>
                              {lead.category || 'Unscored'}
                            </Badge>
                          </td>
                          <td className="px-4 py-3">
                            <Badge variant={freshnessBadgeVariant(lead.freshness?.score.freshness)}>
                              {lead.freshness?.score.freshness || 'unknown'}
                            </Badge>
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <Button
                                size="xs"
                                variant="soft"
                                disabled={analyzingId === id}
                                onClick={() => handleAnalyze(lead)}
                              >
                                <Sparkles className="h-3 w-3" /> Analyze
                              </Button>
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() => {
                                  setEditingLead(lead);
                                  setModalOpen(true);
                                }}
                              >
                                Edit
                              </Button>
                              <Button size="xs" variant="danger" onClick={() => handleDelete(lead)}>
                                Delete
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {filteredLeads.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-4 py-10 text-center text-xs text-slate-400">
                          No leads match your current filter.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      <LeadModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        lead={editingLead}
        defaultStatus={defaultStatus}
        onSaved={() => {
          setModalOpen(false);
          loadLeads();
        }}
      />
    </AppShell>
  );
}
