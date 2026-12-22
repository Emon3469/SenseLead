'use client';

import * as React from 'react';
import { BarChart3 } from 'lucide-react';
import { toast } from 'sonner';
import { AppShell } from '@/components/layout/app-shell';
import { Badge, categoryBadgeVariant } from '@/components/ui/badge';
import { Card, Select, Skeleton } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import type { CalibrationReport } from '@/lib/types';

export default function CalibrationPage() {
  const [report, setReport] = React.useState<CalibrationReport | null>(null);
  const [days, setDays] = React.useState('');
  const [loading, setLoading] = React.useState(true);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.calibration(days ? Number(days) : undefined);
      setReport(res.data);
    } catch (err) {
      toast.error((err as Error).message || 'Could not load calibration report');
    } finally {
      setLoading(false);
    }
  }, [days]);

  React.useEffect(() => {
    load();
  }, [load]);

  return (
    <AppShell>
      <div className="mx-auto max-w-5xl space-y-5 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Model Calibration Report
            </h1>
            <p className="text-xs text-slate-500">
              Measures real agreement between AI verdicts and human reviewer decisions to detect drift.
            </p>
          </div>
          <Select value={days} onChange={(e) => setDays(e.target.value)} className="text-xs">
            <option value="">All time</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
          </Select>
        </div>

        {loading || !report ? (
          <Skeleton className="h-64 w-full" />
        ) : (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
              <Card className="p-4">
                <p className="text-xs text-slate-500">Sample Size</p>
                <p className="mt-1 text-2xl font-bold text-slate-900">{report.sampleSize}</p>
                <Badge variant={report.reliable ? 'emerald' : 'amber'} className="mt-2">
                  {report.reliable ? 'Reliable' : 'Low sample'}
                </Badge>
              </Card>
              <Card className="p-4">
                <p className="text-xs text-slate-500">Agreement Rate</p>
                <p className="mt-1 text-2xl font-bold text-emerald-700">
                  {Math.round(report.agreementRate * 100)}%
                </p>
              </Card>
              <Card className="p-4">
                <p className="text-xs text-slate-500">Override Rate</p>
                <p className="mt-1 text-2xl font-bold text-amber-700">
                  {Math.round(report.overrideRate * 100)}%
                </p>
              </Card>
              <Card className="p-4">
                <p className="text-xs text-slate-500">Breakdown</p>
                <p className="mt-1.5 text-xs font-medium text-slate-700">
                  {report.breakdown.approved} approved · {report.breakdown.edited} edited ·{' '}
                  {report.breakdown.denied} denied
                </p>
              </Card>
            </div>

            <Card className="p-5">
              <div className="mb-2 flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-brand" />
                <h2 className="text-sm font-bold text-slate-900">Summary Assessment</h2>
              </div>
              <p className="text-[13px] text-slate-700">{report.explanation}</p>
            </Card>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <Card className="p-5">
                <h2 className="mb-3 text-sm font-bold text-slate-900">Per-Category Accuracy</h2>
                {report.perCategory.length === 0 ? (
                  <p className="text-xs text-slate-400">No category calls recorded yet.</p>
                ) : (
                  <div className="space-y-3">
                    {report.perCategory.map((row) => (
                      <div key={row.category} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <Badge variant={categoryBadgeVariant(row.category)}>{row.category}</Badge>
                          <span className="font-semibold text-slate-700">
                            {row.agreed}/{row.called} ({Math.round(row.accuracy * 100)}%)
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-surface-column">
                          <div
                            className="h-full rounded-full bg-brand"
                            style={{ width: `${Math.round(row.accuracy * 100)}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>

              <Card className="p-5">
                <h2 className="mb-3 text-sm font-bold text-slate-900">
                  Miscalibration &amp; Missing Signals
                </h2>
                <div className="space-y-3 text-xs">
                  <div>
                    <p className="font-semibold text-slate-600">Over-called</p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {report.overCalled.length ? (
                        report.overCalled.map((c) => (
                          <Badge key={c} variant="rose">
                            {c}
                          </Badge>
                        ))
                      ) : (
                        <span className="text-slate-400">None detected</span>
                      )}
                    </div>
                  </div>
                  <div>
                    <p className="font-semibold text-slate-600">Under-called</p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {report.underCalled.length ? (
                        report.underCalled.map((c) => (
                          <Badge key={c} variant="amber">
                            {c}
                          </Badge>
                        ))
                      ) : (
                        <span className="text-slate-400">None detected</span>
                      )}
                    </div>
                  </div>
                  <div>
                    <p className="font-semibold text-slate-600">Frequently Missing Signals</p>
                    {report.frequentlyMissingSignals.length ? (
                      <ul className="mt-1 space-y-1 text-slate-700">
                        {report.frequentlyMissingSignals.map((s) => (
                          <li key={s.signal}>
                            <strong>{s.signal}</strong>: missing in {s.count} disputed decisions
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-1 text-slate-400">None recorded yet</p>
                    )}
                  </div>
                </div>
              </Card>
            </div>
          </>
        )}
      </div>
    </AppShell>
  );
}
