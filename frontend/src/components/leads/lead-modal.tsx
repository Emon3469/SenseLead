'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { api, normalizeLeadId } from '@/lib/api';
import type { Lead, LeadStatus } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Dialog, Input, Select, Textarea } from '@/components/ui/primitives';

export function LeadModal({
  open,
  onClose,
  onSaved,
  lead,
  defaultStatus = 'New',
}: {
  open: boolean;
  onClose: () => void;
  onSaved: (saved: Lead) => void;
  lead?: Lead | null;
  defaultStatus?: LeadStatus;
}) {
  const isEdit = Boolean(lead);
  const [name, setName] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [phone, setPhone] = React.useState('');
  const [company, setCompany] = React.useState('');
  const [title, setTitle] = React.useState('');
  const [status, setStatus] = React.useState<LeadStatus>(defaultStatus);
  const [message, setMessage] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    setError(null);
    if (lead) {
      setName(lead.name || '');
      setEmail(lead.email || '');
      setPhone(lead.phone || '');
      setCompany(lead.company || '');
      setTitle(lead.title || '');
      setStatus(lead.status);
      setMessage(lead.message || '');
    } else {
      setName('');
      setEmail('');
      setPhone('');
      setCompany('');
      setTitle('');
      setStatus(defaultStatus);
      setMessage('');
    }
  }, [open, lead, defaultStatus]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        email: email.trim(),
        phone: phone.trim() || undefined,
        company: company.trim() || undefined,
        title: title.trim() || undefined,
        message: message.trim() || undefined,
      };
      const res = isEdit && lead
        ? await api.updateLead(normalizeLeadId(lead), payload)
        : await api.createLead({ ...payload, status });
      toast.success(isEdit ? 'Lead updated' : 'Lead created');
      onSaved(res.data);
    } catch (err) {
      setError((err as Error).message || 'Failed to save lead');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={isEdit ? 'Edit Lead' : 'Create Lead'}
      description={
        isEdit
          ? 'Update lead details. Changes are tracked in the activity timeline.'
          : 'Add an inbound lead to qualify through the guarded AI pipeline.'
      }
    >
      <form onSubmit={handleSubmit} className="space-y-3.5">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">Full Name *</label>
            <Input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Priya Raman"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">Work Email *</label>
            <Input
              required
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="priya@northwind.io"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">Company</label>
            <Input
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              placeholder="Northwind Logistics"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">Job Title</label>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="VP of Revenue Operations"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-600">Phone</label>
            <Input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+1 415 555 0101"
            />
          </div>
          {!isEdit && (
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">Initial Status</label>
              <Select
                className="w-full"
                value={status}
                onChange={(e) => setStatus(e.target.value as LeadStatus)}
              >
                <option value="New">New</option>
                <option value="Contacted">Contacted</option>
                <option value="Qualified">Qualified</option>
                <option value="Closed">Closed</option>
              </Select>
            </div>
          )}
        </div>

        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-600">
            Message / Inquiry
          </label>
          <Textarea
            rows={4}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="We have budget approved for 40 seats and need SSO + a demo before Q3 kickoff."
          />
        </div>

        {error && (
          <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-surface-border pt-3">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? 'Saving...' : isEdit ? 'Save Changes' : 'Create Lead'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
