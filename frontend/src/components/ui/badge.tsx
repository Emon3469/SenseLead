import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold leading-tight',
  {
    variants: {
      variant: {
        neutral: 'bg-slate-100 text-slate-600',
        blue: 'bg-sky-100 text-sky-700',
        indigo: 'bg-indigo-100 text-indigo-700',
        emerald: 'bg-emerald-100 text-emerald-700',
        amber: 'bg-amber-100 text-amber-800',
        rose: 'bg-rose-100 text-rose-700',
        navy: 'bg-navy/10 text-navy',
      },
    },
    defaultVariants: {
      variant: 'neutral',
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export function statusBadgeVariant(status?: string | null) {
  switch (status) {
    case 'New':
      return 'blue' as const;
    case 'Contacted':
      return 'indigo' as const;
    case 'Qualified':
      return 'emerald' as const;
    case 'Closed':
      return 'rose' as const;
    default:
      return 'neutral' as const;
  }
}

export function categoryBadgeVariant(category?: string | null) {
  switch (category) {
    case 'Hot':
      return 'rose' as const;
    case 'Warm':
      return 'amber' as const;
    case 'Cold':
      return 'blue' as const;
    default:
      return 'neutral' as const;
  }
}

export function freshnessBadgeVariant(freshness?: string | null) {
  switch (freshness) {
    case 'fresh':
      return 'emerald' as const;
    case 'aging':
      return 'amber' as const;
    case 'stale':
      return 'rose' as const;
    default:
      return 'neutral' as const;
  }
}

export function policyBadgeVariant(decision?: string | null) {
  switch (decision) {
    case 'allow':
      return 'emerald' as const;
    case 'review':
      return 'amber' as const;
    case 'refuse':
      return 'rose' as const;
    default:
      return 'neutral' as const;
  }
}
