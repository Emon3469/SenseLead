'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  Activity,
  Mail,
  Pencil,
  Phone,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { AppShell } from '@/components/layout/app-shell';
import { AiVerdictPanel } from '@/components/leads/ai-verdict-panel';
import { LeadModal } from '@/components/leads/lead-modal';
import {
  Badge,
  categoryBadgeVariant,
  statusBadgeVariant,
} from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Avatar, Input, Select } from '@/components/ui/primitives';
import { useAuth } from '@/components/providers/auth-provider';
import { api, normalizeLeadId } from '@/lib/api';
import type { ActivityItem, AnalyzeLeadResult, Lead, LeadStatus } from '@/lib/types';
import { cn, formatDateTime } from '@/lib/utils';

type TabId = 'info' | 'ai' | 'activity';

function ContactsInner() {
  const searchParams = useSearchParams();
  const initialId = searchParams.get('id');
  const { refreshPendingCount } = useAuth();

  const [leads, setLeads] = React.useState<Lead[]>([]);
  const [selectedId, setSelectedId] = React.useState<string | null>(initialId);
  const [tab, setTab] = React.useState<TabId>('info');
  const [search, setSearch] = React.useState('');
  const [sortOrder, setSortOrder] = React.useState<'asc' | 'desc'>('asc');
  const [timeline, setTimeline] = React.useState<ActivityItem[]>([]);
  const [analysisMap, setAnalysisMap] = React.useState<Record<string, AnalyzeLeadResult>>({});
  const [analyzing, setAnalyzing] = React.useState(false);
  const [modalOpen, setModalOpen] = React.useState(false);
  const [editingLead, setEditingLead] = React.useState<Lead | null>(null);

  const loadLeads = React.useCallback(async () => {
    try {
      const res = await api.listLeads({ limit: 100, sortBy: 'name', sortOrder });
      const items = res.data || [];
      setLeads(items);
      if (!selectedId && items.length > 0) {
        setSelectedId(initialId || normalizeLeadId(items[0]!));
      }
    } catch (err) {
      toast.error((err as Error).message || 'Could not load contacts');
    }
  }, [sortOrder, initialId, selectedId]);

  React.useEffect(() => {
    loadLeads();
  }, [loadLeads]);

  const selectedLead = React.useMemo(
    () => leads.find((l) => normalizeLeadId(l) === selectedId) || null,
    [leads, selectedId],
  );

  React.useEffect(() => {
    if (!selectedLead) return;
    const id = normalizeLeadId(selectedLead);
    api
      .leadTimeline(id)
      .then((res) => setTimeline(res.data || []))
      .catch(() => setTimeline([]));
  }, [selectedLead]);

  const filtered = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return leads;
    return leads.filter((l) =>
      `${l.name} ${l.email} ${l.company || ''} ${l.title || ''}`.toLowerCase().includes(q),
    );
  }, [leads, search]);

  const handleAnalyze = async () => {
    if (!selectedLead) return;
    const id = normalizeLeadId(selectedLead);
    setAnalyzing(true);
    try {
      const res = await api.analyzeLead(id);
      setAnalysisMap((prev) => ({ ...prev, [id]: res.data }));
      setTab('ai');
      if (res.data.outcome === 'pending_approval') {
        toast.warning('Analysis queued for HITL approval');
      } else if (res.data.outcome === 'rejected') {
        toast.error('Blocked by ethical/security policy');
      } else {
        toast.success(`Verdict: ${res.data.category || res.data.outcome}`);
      }
      await Promise.all([loadLeads(), refreshPendingCount()]);
    } catch (err) {
      toast.error((err as Error).message || 'Analysis failed');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleStatusChange = async (status: LeadStatus) => {
    if (!selectedLead) return;
    try {
      await api.updateLeadStatus(normalizeLeadId(selectedLead), status);
      toast.success(`Status changed to ${status}`);
      await loadLeads();
    } catch (err) {
      toast.error((err as Error).message || 'Invalid status transition');
    }
  };

  const handleDelete = async () => {
    if (!selectedLead) return;
    if (!confirm(`Soft-delete "${selectedLead.name}"?`)) return;
    try {
      await api.deleteLead(normalizeLeadId(selectedLead));
      toast.success('Contact deleted');
      setSelectedId(null);
      await loadLeads();
    } catch (err) {
      toast.error((err as Error).message || 'Delete failed');
    }
  };

  return (
    <AppShell onLeadCreated={loadLeads}>
      <div className="grid h-full min-h-[calc(100vh-56px)] grid-cols-1 lg:grid-cols-12">
        {/* Left List Column (exact Marketprod style) */}
        <section className="flex flex-col border-r border-surface-border bg-white lg:col-span-5 xl:col-span-4">
          <div className="flex items-center justify-between px-5 pb-3 pt-5">
            <h1 className="text-[22px] font-bold tracking-tight text-slate-900">Contacts</h1>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setEditingLead(null);
                setModalOpen(true);
              }}
            >
              <Plus className="h-3.5 w-3.5" /> Add Contact
            </Button>
          </div>

          <div className="flex items-center gap-2 px-5 pb-3">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search contacts..."
                className="pl-8 text-xs"
              />
            </div>
            <Select
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value as 'asc' | 'desc')}
              className="text-xs"
            >
              <option value="asc">A–Z</option>
              <option value="desc">Z–A</option>
            </Select>
          </div>

          <div className="flex-1 divide-y divide-surface-border overflow-y-auto border-t border-surface-border">
            {filtered.map((lead) => {
              const id = normalizeLeadId(lead);
              const active = id === selectedId;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setSelectedId(id)}
                  className={cn(
                    'flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left transition-colors',
                    active ? 'bg-surface-hover' : 'hover:bg-surface-subtle',
                  )}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <Avatar name={lead.name} size="md" />
                    <div className="min-w-0">
                      <p className="truncate text-[13.5px] font-semibold text-slate-900">
                        {lead.name}
                      </p>
                      <p className="truncate text-xs text-slate-500">
                        {lead.title || lead.company || 'Lead'}
                      </p>
                    </div>
                  </div>
                  <div className="hidden min-w-0 text-right sm:block">
                    <p className="truncate text-xs text-slate-600">{lead.phone || '—'}</p>
                    <p className="truncate text-[11.5px] text-slate-400">{lead.email}</p>
                  </div>
                </button>
              );
            })}
            {filtered.length === 0 && (
              <p className="px-5 py-12 text-center text-xs text-slate-400">No contacts found.</p>
            )}
          </div>
        </section>

        {/* Right Profile Detail Column (exact Marketprod style) */}
        <section className="overflow-y-auto bg-surface-subtle/40 p-6 lg:col-span-7 xl:col-span-8">
          {!selectedLead ? (
            <div className="flex h-full items-center justify-center rounded-xl border border-dashed border-surface-border bg-white p-12 text-center">
              <p className="text-sm text-slate-500">
                Select a contact from the left list to inspect their full profile, AI verdict, and
                activity history.
              </p>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl space-y-5">
              {/* Profile Header */}
              <div className="rounded-xl border border-surface-border bg-white p-6 shadow-card">
                <div className="flex flex-col items-center gap-4 sm:flex-row sm:justify-between">
                  <div className="flex flex-col items-center gap-4 sm:flex-row">
                    <Avatar name={selectedLead.name} size="xl" />
                    <div className="text-center sm:text-left">
                      <h2 className="text-xl font-bold text-slate-900">{selectedLead.name}</h2>
                      <p className="text-sm text-slate-500">
                        {selectedLead.title || 'No title'}
                        {selectedLead.company ? ` · ${selectedLead.company}` : ''}
                      </p>
                      <div className="mt-2 flex flex-wrap justify-center gap-1.5 sm:justify-start">
                        <Badge variant={statusBadgeVariant(selectedLead.status)}>
                          {selectedLead.status}
                        </Badge>
                        <Badge variant={categoryBadgeVariant(selectedLead.category)}>
                          {selectedLead.category || 'Unscored'}
                        </Badge>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <Button variant="primary" size="sm" disabled={analyzing} onClick={handleAnalyze}>
                      <Sparkles className={cn('h-3.5 w-3.5', analyzing && 'animate-spin')} />
                      {analyzing ? 'Analyzing...' : 'Run AI Analysis'}
                    </Button>
                    <Button
                      variant="outline"
                      size="icon"
                      title="Edit contact"
                      onClick={() => {
                        setEditingLead(selectedLead);
                        setModalOpen(true);
                      }}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button variant="danger" size="icon" title="Delete contact" onClick={handleDelete}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>

                {/* Underlined Tabs (exact Marketprod style) */}
                <div className="mt-6 flex gap-6 border-b border-surface-border">
                  {[
                    { id: 'info' as const, label: 'Contact info' },
                    { id: 'ai' as const, label: 'AI & Guardrails' },
                    { id: 'activity' as const, label: `Activity (${timeline.length})` },
                  ].map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setTab(t.id)}
                      className={cn(
                        'border-b-2 pb-2.5 text-[13px] font-semibold transition-colors',
                        tab === t.id
                          ? 'border-slate-900 text-slate-900'
                          : 'border-transparent text-slate-500 hover:text-slate-800',
                      )}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                {/* Tab Content */}
                <div className="pt-5">
                  {tab === 'info' && (
                    <div className="space-y-4">
                      {/* Basic Card */}
                      <div className="rounded-lg border border-surface-border p-4">
                        <div className="mb-3 flex items-center justify-between">
                          <h3 className="text-sm font-bold text-slate-900">Basic</h3>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingLead(selectedLead);
                              setModalOpen(true);
                            }}
                            className="rounded p-1 text-slate-400 hover:bg-surface-hover hover:text-slate-700"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <div className="grid grid-cols-1 gap-4 text-[13px] sm:grid-cols-2">
                          <div>
                            <p className="text-xs text-slate-500">Name</p>
                            <p className="font-medium text-slate-900">{selectedLead.name}</p>
                          </div>
                          <div>
                            <p className="text-xs text-slate-500">Job title</p>
                            <p className="font-medium text-slate-900">{selectedLead.title || '—'}</p>
                          </div>
                          <div>
                            <p className="text-xs text-slate-500">Account</p>
                            <p className="font-medium text-slate-900">{selectedLead.company || '—'}</p>
                          </div>
                          <div>
                            <p className="text-xs text-slate-500">Pipeline Status</p>
                            <Select
                              className="mt-0.5 h-8 text-xs"
                              value={selectedLead.status}
                              onChange={(e) => handleStatusChange(e.target.value as LeadStatus)}
                            >
                              <option value="New">New</option>
                              <option value="Contacted">Contacted</option>
                              <option value="Qualified">Qualified</option>
                              <option value="Closed">Closed</option>
                            </Select>
                          </div>
                        </div>
                      </div>

                      {/* Communication Card */}
                      <div className="rounded-lg border border-surface-border p-4">
                        <h3 className="mb-3 text-sm font-bold text-slate-900">Communication</h3>
                        <div className="grid grid-cols-1 gap-4 text-[13px] sm:grid-cols-2">
                          <div>
                            <p className="flex items-center gap-1 text-xs text-slate-500">
                              <Mail className="h-3 w-3" /> Email
                            </p>
                            <p className="font-medium text-slate-900">{selectedLead.email}</p>
                          </div>
                          <div>
                            <p className="flex items-center gap-1 text-xs text-slate-500">
                              <Phone className="h-3 w-3" /> Phone
                            </p>
                            <p className="font-medium text-slate-900">{selectedLead.phone || '—'}</p>
                          </div>
                        </div>
                        <div className="mt-4">
                          <p className="text-xs text-slate-500">Inbound Message</p>
                          <p className="mt-1 rounded-md bg-surface-subtle p-3 text-[13px] text-slate-700">
                            {selectedLead.message || 'No message provided.'}
                          </p>
                        </div>
                      </div>

                      {/* Firmographics Card */}
                      <div className="rounded-lg border border-surface-border p-4">
                        <h3 className="mb-3 text-sm font-bold text-slate-900">
                          Firmographics (Enrichment)
                        </h3>
                        {selectedLead.enrichment ? (
                          <div className="grid grid-cols-2 gap-3 text-[13px] sm:grid-cols-3">
                            <div>
                              <p className="text-xs text-slate-500">Source</p>
                              <p className="font-medium capitalize text-slate-900">
                                {selectedLead.enrichment.source}
                              </p>
                            </div>
                            <div>
                              <p className="text-xs text-slate-500">Industry</p>
                              <p className="font-medium text-slate-900">
                                {selectedLead.enrichment.industry || '—'}
                              </p>
                            </div>
                            <div>
                              <p className="text-xs text-slate-500">Company Size</p>
                              <p className="font-medium text-slate-900">
                                {selectedLead.enrichment.companySize || '—'}
                              </p>
                            </div>
                            <div>
                              <p className="text-xs text-slate-500">Location</p>
                              <p className="font-medium text-slate-900">
                                {selectedLead.enrichment.location || '—'}
                              </p>
                            </div>
                            <div className="col-span-2">
                              <p className="text-xs text-slate-500">Technologies</p>
                              <p className="font-medium text-slate-900">
                                {(selectedLead.enrichment.technologies || []).join(', ') || '—'}
                              </p>
                            </div>
                          </div>
                        ) : (
                          <p className="text-xs text-slate-500">
                            Not enriched yet. Click &ldquo;Run AI Analysis&rdquo; to enrich and score.
                          </p>
                        )}
                      </div>
                    </div>
                  )}

                  {tab === 'ai' && (
                    <AiVerdictPanel
                      lead={selectedLead}
                      analysis={analysisMap[normalizeLeadId(selectedLead)]}
                    />
                  )}

                  {tab === 'activity' && (
                    <div className="space-y-3">
                      {timeline.length === 0 ? (
                        <p className="py-8 text-center text-xs text-slate-400">
                          No activity recorded yet.
                        </p>
                      ) : (
                        timeline.map((item) => (
                          <div
                            key={item._id}
                            className="flex gap-3 rounded-lg border border-surface-border bg-white p-3.5"
                          >
                            <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-soft text-brand">
                              <Activity className="h-3.5 w-3.5" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-xs font-bold text-slate-900">{item.type}</span>
                                <span className="text-[11px] text-slate-400">
                                  {formatDateTime(item.createdAt)}
                                </span>
                              </div>
                              <p className="mt-0.5 text-xs text-slate-600">{item.message}</p>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </section>
      </div>

      <LeadModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        lead={editingLead}
        onSaved={() => {
          setModalOpen(false);
          loadLeads();
        }}
      />
    </AppShell>
  );
}

export default function ContactsPage() {
  return (
    <Suspense fallback={<div className="flex h-screen items-center justify-center text-xs text-slate-500">Loading contacts...</div>}>
      <ContactsInner />
    </Suspense>
  );
}
