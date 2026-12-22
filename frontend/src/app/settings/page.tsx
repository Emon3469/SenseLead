'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2, LogOut, Server, Shield } from 'lucide-react';
import { toast } from 'sonner';
import { AppShell } from '@/components/layout/app-shell';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, Input } from '@/components/ui/primitives';
import { useAuth } from '@/components/providers/auth-provider';
import { api, DEFAULT_API_URL, getApiBaseUrl, resetApiBaseUrl, setApiBaseUrl } from '@/lib/api';
import type { SessionInfo } from '@/lib/types';
import { formatDateTime } from '@/lib/utils';

export default function SettingsPage() {
  const { user, logout } = useAuth();
  const router = useRouter();
  const [apiUrl, setApiUrl] = React.useState(DEFAULT_API_URL);
  const [health, setHealth] = React.useState<{
    status: string;
    service: string;
    uptimeSeconds: number;
  } | null>(null);
  const [healthError, setHealthError] = React.useState<string | null>(null);
  const [sessions, setSessions] = React.useState<SessionInfo[]>([]);

  React.useEffect(() => {
    setApiUrl(getApiBaseUrl());
    api
      .sessions()
      .then((res) => setSessions(res.data || []))
      .catch(() => setSessions([]));
    api
      .health()
      .then((res) => {
        setHealth(res);
        setHealthError(null);
      })
      .catch((err) => setHealthError((err as Error).message));
  }, []);

  const handleSaveApiUrl = async () => {
    setApiUrl(setApiBaseUrl(apiUrl));
    try {
      const res = await api.health();
      setHealth(res);
      setHealthError(null);
      toast.success('Backend API connected');
    } catch (err) {
      setHealth(null);
      setHealthError((err as Error).message);
      toast.error('Could not reach backend health endpoint');
    }
  };

  const handleResetApiUrl = async () => {
    setApiUrl(resetApiBaseUrl());
    try {
      const res = await api.health();
      setHealth(res);
      setHealthError(null);
      toast.success('Reset to default backend API URL');
    } catch (err) {
      setHealth(null);
      setHealthError((err as Error).message);
    }
  };

  const handleLogoutAll = async () => {
    try {
      await api.logoutAll();
      await logout();
      toast.success('All sessions revoked');
      router.replace('/login');
    } catch (err) {
      toast.error((err as Error).message || 'Could not revoke sessions');
    }
  };

  return (
    <AppShell>
      <div className="mx-auto max-w-4xl space-y-5 p-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Settings</h1>
          <p className="text-xs text-slate-500">
            Account profile, backend connection health, and active rotating JWT sessions.
          </p>
        </div>

        <Card className="p-5">
          <h2 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-900">
            <Shield className="h-4 w-4 text-brand" /> Account Profile
          </h2>
          <div className="grid grid-cols-1 gap-4 text-[13px] sm:grid-cols-3">
            <div>
              <p className="text-xs text-slate-500">Name</p>
              <p className="font-semibold text-slate-900">{user?.name}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Email</p>
              <p className="font-semibold text-slate-900">{user?.email}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Role</p>
              <Badge variant="blue">{user?.role}</Badge>
            </div>
          </div>
        </Card>

        <Card className="p-5">
          <h2 className="mb-3 flex items-center gap-2 text-sm font-bold text-slate-900">
            <Server className="h-4 w-4 text-brand" /> Backend API Connection
          </h2>
          <div className="flex flex-wrap gap-2">
            <Input
              className="max-w-md"
              value={apiUrl}
              onChange={(e) => setApiUrl(e.target.value)}
              placeholder="https://senselead-api.onrender.com/api"
            />
            <Button variant="primary" size="sm" onClick={handleSaveApiUrl}>
              Save &amp; Test Health
            </Button>
            <Button variant="outline" size="sm" onClick={handleResetApiUrl}>
              Reset Default
            </Button>
          </div>
          {health && (
            <p className="mt-3 flex items-center gap-1.5 text-xs text-emerald-700">
              <CheckCircle2 className="h-3.5 w-3.5" /> Connected to {health.service} (status:{' '}
              {health.status}, uptime: {health.uptimeSeconds}s)
            </p>
          )}
          {healthError && <p className="mt-3 text-xs text-rose-600">{healthError}</p>}
        </Card>

        <Card className="p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900">Active Sessions ({sessions.length})</h2>
            <Button variant="danger" size="xs" onClick={handleLogoutAll}>
              <LogOut className="h-3 w-3" /> Revoke All Sessions
            </Button>
          </div>
          {sessions.length === 0 ? (
            <p className="text-xs text-slate-400">No session records returned.</p>
          ) : (
            <div className="divide-y divide-surface-border text-xs">
              {sessions.map((s) => (
                <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div>
                    <p className="font-medium text-slate-800">{s.userAgent || 'Browser session'}</p>
                    <p className="text-slate-500">IP: {s.ip || 'unknown'}</p>
                  </div>
                  <span className="text-slate-400">Created {formatDateTime(s.createdAt)}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </AppShell>
  );
}
