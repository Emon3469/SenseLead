'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  BarChart3,
  Bell,
  Gauge,
  LogOut,
  Plus,
  Settings,
  ShieldCheck,
  Sparkles,
  UserRound,
  Users,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/components/providers/auth-provider';
import { Avatar } from '@/components/ui/primitives';
import { LeadModal } from '@/components/leads/lead-modal';
import { cn } from '@/lib/utils';

const NAV_ITEMS = [
  { href: '/dashboard', label: 'Dashboard', icon: Gauge },
  { href: '/leads', label: 'Leads Board', icon: Users },
  { href: '/contacts', label: 'Contacts', icon: UserRound },
  { href: '/approvals', label: 'HITL Approvals', icon: ShieldCheck, showBadge: true },
  { href: '/analyses', label: 'AI Analyses', icon: Sparkles },
  { href: '/calibration', label: 'Calibration', icon: BarChart3 },
];

export function AppShell({
  children,
  onLeadCreated,
}: {
  children: React.ReactNode;
  onLeadCreated?: () => void;
}) {
  const { user, loading, logout, pendingApprovalsCount } = useAuth();
  const pathname = usePathname();
  const router = useRouter();
  const [quickCreateOpen, setQuickCreateOpen] = React.useState(false);

  React.useEffect(() => {
    if (!loading && !user) {
      router.replace('/login');
    }
  }, [loading, user, router]);

  if (loading || !user) {
    return (
      <div className="flex h-screen items-center justify-center bg-surface-subtle">
        <div className="flex flex-col items-center gap-3">
          <div className="h-9 w-9 animate-spin rounded-full border-2 border-brand/20 border-t-brand" />
          <p className="text-xs font-medium text-slate-500">Loading SenseLead workspace...</p>
        </div>
      </div>
    );
  }

  const handleLogout = async () => {
    await logout();
    toast.success('Signed out safely');
    router.replace('/login');
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-white">
      {/* Top Navy Header (exact Salessage style) */}
      <header className="flex h-14 shrink-0 items-center justify-between bg-navy px-4 text-white shadow-sm">
        <Link href="/leads" className="flex items-center gap-2.5 hover:opacity-95">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand/20 ring-1 ring-white/20">
            <BarChart3 className="h-4.5 w-4.5 text-sky-300" />
          </div>
          <span className="text-[17px] font-bold tracking-tight">SenseLead</span>
        </Link>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setQuickCreateOpen(true)}
            title="Quick create lead"
            aria-label="Quick create lead"
            className="flex h-8 w-8 items-center justify-center rounded-full bg-brand text-white transition-colors hover:bg-brand-hover"
          >
            <Plus className="h-4 w-4 stroke-[2.5]" />
          </button>

          <div className="mx-1 h-6 w-px bg-white/15" />

          <Link
            href="/approvals"
            title="HITL Approvals Queue"
            className="relative flex h-8 w-8 items-center justify-center rounded-full border border-white/20 text-white/85 transition-colors hover:bg-white/10 hover:text-white"
          >
            <ShieldCheck className="h-4 w-4" />
            {pendingApprovalsCount > 0 && (
              <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white">
                {pendingApprovalsCount > 9 ? '9+' : pendingApprovalsCount}
              </span>
            )}
          </Link>

          <Link
            href="/analyses"
            title="AI Analysis History"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-white/20 text-white/85 transition-colors hover:bg-white/10 hover:text-white"
          >
            <Zap className="h-4 w-4" />
          </Link>

          <Link
            href="/approvals"
            title="Notifications"
            className="relative flex h-8 w-8 items-center justify-center rounded-full border border-white/20 text-white/85 transition-colors hover:bg-white/10 hover:text-white"
          >
            <Bell className="h-4 w-4" />
          </Link>

          <div className="mx-1 h-6 w-px bg-white/15" />

          <div className="flex items-center gap-2.5">
            <Avatar name={user.name} size="sm" className="ring-2 ring-white/20" />
            <div className="hidden text-left leading-tight sm:block">
              <p className="text-[12.5px] font-semibold text-white">{user.name}</p>
              <p className="text-[10.5px] text-sky-200/80">{user.role} · SenseLead</p>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              title="Sign out"
              aria-label="Sign out"
              className="ml-1 flex h-8 w-8 items-center justify-center rounded-md text-white/75 hover:bg-white/10 hover:text-white"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Body: Slim Icon Rail + Content */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside className="flex w-14 shrink-0 flex-col items-center justify-between border-r border-surface-border bg-white py-3">
          <nav className="flex flex-col items-center gap-1.5">
            {NAV_ITEMS.map(({ href, label, icon: Icon, showBadge }) => {
              const active = pathname === href || pathname.startsWith(`${href}/`);
              return (
                <Link
                  key={href}
                  href={href}
                  title={label}
                  aria-label={label}
                  className={cn(
                    'relative flex h-9 w-9 items-center justify-center rounded-lg transition-colors',
                    active
                      ? 'bg-brand-soft text-brand'
                      : 'text-slate-500 hover:bg-surface-hover hover:text-slate-800',
                  )}
                >
                  <Icon className="h-[18px] w-[18px]" />
                  {showBadge && pendingApprovalsCount > 0 && (
                    <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-rose-500" />
                  )}
                </Link>
              );
            })}
          </nav>

          <div className="flex flex-col items-center gap-1.5">
            <Link
              href="/settings"
              title="Settings & API Health"
              aria-label="Settings"
              className={cn(
                'flex h-9 w-9 items-center justify-center rounded-lg transition-colors',
                pathname === '/settings'
                  ? 'bg-brand-soft text-brand'
                  : 'text-slate-500 hover:bg-surface-hover hover:text-slate-800',
              )}
            >
              <Settings className="h-[18px] w-[18px]" />
            </Link>
          </div>
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto bg-white">{children}</main>
      </div>

      <LeadModal
        open={quickCreateOpen}
        onClose={() => setQuickCreateOpen(false)}
        onSaved={() => {
          setQuickCreateOpen(false);
          if (onLeadCreated) {
            onLeadCreated();
          } else {
            router.push('/leads');
          }
        }}
      />
    </div>
  );
}
