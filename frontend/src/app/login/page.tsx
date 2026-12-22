'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { BarChart3, Lock, ShieldCheck, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/components/providers/auth-provider';
import { DEFAULT_API_URL, getApiBaseUrl, setApiBaseUrl } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/primitives';

export default function LoginPage() {
  const { user, loading, login } = useAuth();
  const router = useRouter();
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [apiUrl, setApiUrl] = React.useState(DEFAULT_API_URL);
  const [showApiConfig, setShowApiConfig] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  React.useEffect(() => {
    setApiUrl(getApiBaseUrl());
  }, []);

  React.useEffect(() => {
    if (!loading && user) router.replace('/leads');
  }, [loading, user, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (showApiConfig) {
        setApiUrl(setApiBaseUrl(apiUrl));
      }
      await login(email.trim(), password);
      toast.success('Welcome back to SenseLead');
      router.replace('/leads');
    } catch (err) {
      setError((err as Error).message || 'Invalid email or password');
    } finally {
      setSubmitting(false);
    }
  };

  const applyPreset = (role: 'agent' | 'admin') => {
    if (role === 'agent') {
      setEmail('agent@leadforge.dev');
      setPassword('Agent@12345');
    } else {
      setEmail('admin@leadforge.dev');
      setPassword('Admin@12345');
    }
  };

  return (
    <div className="grid min-h-screen grid-cols-1 lg:grid-cols-12">
      {/* Left Brand Panel */}
      <div className="hidden flex-col justify-between bg-navy p-10 text-white lg:col-span-5 lg:flex">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand/25 ring-1 ring-white/20">
            <BarChart3 className="h-5 w-5 text-sky-300" />
          </div>
          <span className="text-xl font-bold tracking-tight">SenseLead</span>
        </div>

        <div className="space-y-6">
          <h1 className="text-3xl font-bold leading-tight tracking-tight">
            Explainable, guarded, human-supervised lead qualification.
          </h1>
          <p className="text-sm leading-relaxed text-sky-100/80">
            Every inbound lead passes through threat scanning, ethical-use policy checks,
            resilient third-party enrichment, RAG-grounded scoring, and human-in-the-loop review.
          </p>
          <div className="space-y-3 pt-2 text-xs text-sky-100/90">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="h-4 w-4 text-emerald-300" />
              <span>OWASP prompt-injection, SQLi/NoSQLi, image phishing & GDPR guardrails</span>
            </div>
            <div className="flex items-center gap-2.5">
              <Sparkles className="h-4 w-4 text-sky-300" />
              <span>Structured Hot / Warm / Cold verdicts with BANT evidence provenance</span>
            </div>
            <div className="flex items-center gap-2.5">
              <Lock className="h-4 w-4 text-amber-300" />
              <span>Rotating JWT sessions, tenant isolation & full activity audit trail</span>
            </div>
          </div>
        </div>

        <p className="text-xs text-sky-200/60">LeadForge AI · Mid-Level Assessment Edition</p>
      </div>

      {/* Right Sign-in Form */}
      <div className="flex items-center justify-center bg-surface-subtle p-6 lg:col-span-7">
        <div className="w-full max-w-md rounded-xl border border-surface-border bg-white p-8 shadow-card">
          <div className="mb-6">
            <h2 className="text-2xl font-bold tracking-tight text-slate-900">Sign in</h2>
            <p className="mt-1 text-xs text-slate-500">
              Access your leads board, HITL approval queue, and calibration report.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">Work Email</label>
              <Input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="agent@leadforge.dev"
                autoComplete="email"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">Password</label>
              <Input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                autoComplete="current-password"
              />
            </div>

            <div>
              <button
                type="button"
                onClick={() => setShowApiConfig((v) => !v)}
                className="text-[11px] font-semibold text-brand hover:underline"
              >
                {showApiConfig ? 'Hide' : 'Configure'} backend API URL
              </button>
              {showApiConfig && (
                <Input
                  type="url"
                  className="mt-1.5"
                  value={apiUrl}
                  onChange={(e) => setApiUrl(e.target.value)}
                  placeholder="https://senselead-api.onrender.com/api"
                />
              )}
            </div>

            {error && (
              <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                {error}
              </div>
            )}

            <Button type="submit" variant="primary" className="w-full" disabled={submitting}>
              {submitting ? 'Signing in...' : 'Sign in to SenseLead'}
            </Button>
          </form>

          <div className="mt-5 flex items-center justify-between border-t border-surface-border pt-4">
            <span className="text-xs text-slate-500">Demo accounts:</span>
            <div className="flex gap-2">
              <Button type="button" variant="soft" size="xs" onClick={() => applyPreset('agent')}>
                Fill Agent
              </Button>
              <Button type="button" variant="outline" size="xs" onClick={() => applyPreset('admin')}>
                Fill Admin
              </Button>
            </div>
          </div>

          <p className="mt-5 text-center text-xs text-slate-500">
            New here?{' '}
            <Link href="/register" className="font-semibold text-brand hover:underline">
              Create an account
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
