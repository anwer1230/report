import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  ApiStateResponse,
  ArtifactInfo,
  JobInput,
  ProjectFileInfo,
  RunResult,
  SchedulingMode,
  SolutionStrategy,
} from './types';
import { InteractiveGantt } from './components/InteractiveGantt';
import { VerificationTables } from './components/VerificationTables';
import { TerminalAndFiles } from './components/TerminalAndFiles';

const STRATEGY_DESCRIPTIONS: Record<
  SolutionStrategy,
  { arTitle: string; enTitle: string; arDetail: string; enDetail: string }
> = {
  deadline_relaxation: {
    arTitle: 'تعديل المواعيد النهائية (على نفس 3 معالجات)',
    enTitle: 'Deadline Relaxation (3 CPUs)',
    arDetail:
      'الإبقاء على المهام العشر وأوقات الوصول والتنفيذ (r, p) كما هي على 3 معالجات، وتمديد المواعيد المستحيلة إلى الحد الأدنى الممكن تحت EDF.',
    enDetail:
      'Keep all 10 jobs and original (r, p) on 3 CPUs, extending only the infeasible deadlines to their minimal EDF-achievable values.',
  },
  admission_control: {
    arTitle: 'استبعاد المهام المسببة للاختناق (على نفس 3 معالجات)',
    enTitle: 'Admission Control / Job Shedding (3 CPUs)',
    arDetail:
      'الحفاظ على القيم الأصلية الصارمة (r, p, d) على 3 معالجات عبر تأجيل أو استبعاد المهام المسببة للاختناق ({j1, j5}) لضمان نجاح باقي المهام.',
    enDetail:
      'Keep exact original (r, p, d) on 3 CPUs by deferring/shedding the overloading bottleneck jobs so all admitted jobs meet strict deadlines.',
  },
  burst_compression: {
    arTitle: 'تقليص أزمنة التنفيذ / مضاعفة السرعة (على 3 معالجات)',
    enTitle: 'Burst-Time Compression / Speed Scaling (3 CPUs)',
    arDetail:
      'الإبقاء على المهام العشر ومواعيدها الأصلية (r, d) على 3 معالجات مع تقليص زمن التنفيذ (p) عبر تحسين الأداء حتى تنجح كلها قبل مواعيدها.',
    enDetail:
      'Keep all 10 jobs and original (r, d) on 3 CPUs while scaling burst times p via workload optimization or faster processors.',
  },
  add_cpu_moldable: {
    arTitle: 'توسيع العتاد (4 معالجات) + تقطيع EDF',
    enTitle: 'Hardware Scaling (4 CPUs) + Moldable EDF',
    arDetail:
      'مقارنة عبر إضافة معالج رابع مع السماح بتقطيع المهمة الواحدة عبر المعالجات المتاحة لكل وحدة زمنية.',
    enDetail:
      'Alternative hardware comparison adding a 4th identical CPU with unit-quantum parallel slicing across CPUs.',
  },
};

export default function App() {
  const [lang, setLang] = useState<'ar' | 'en'>('ar');
  const [loading, setLoading] = useState<boolean>(true);
  const [running, setRunning] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [runData, setRunData] = useState<RunResult | null>(null);
  const [files, setFiles] = useState<ProjectFileInfo[]>([]);
  const [artifacts, setArtifacts] = useState<ArtifactInfo[]>([]);

  const [jobsDraft, setJobsDraft] = useState<JobInput[]>([]);
  const [baseCpus, setBaseCpus] = useState<number>(3);
  const [mode, setMode] = useState<SchedulingMode>('non_preemptive');
  const [strategy, setStrategy] = useState<SolutionStrategy>('deadline_relaxation');
  const [chartView, setChartView] = useState<'interactive' | 'png'>('interactive');

  const applyResponse = useCallback((data: ApiStateResponse) => {
    setRunData(data.run);
    setFiles(data.files);
    setArtifacts(data.artifacts);
    setJobsDraft(data.run.jobs);
    setBaseCpus(data.run.baseCpus);
    setMode(data.run.mode);
    setStrategy(data.run.strategy);
  }, []);

  const fetchState = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/state');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data: ApiStateResponse = await res.json();
      applyResponse(data);
    } catch (err: any) {
      setError(err?.message || 'Failed to connect to execution backend');
    } finally {
      setLoading(false);
    }
  }, [applyResponse]);

  useEffect(() => {
    fetchState();
  }, [fetchState]);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);

  const executeWithParams = async (
    nextJobs = jobsDraft,
    nextCpus = baseCpus,
    nextMode = mode,
    nextStrategy = strategy
  ) => {
    setRunning(true);
    setError(null);
    try {
      const res = await fetch('/api/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobs: nextJobs,
          baseCpus: nextCpus,
          mode: nextMode,
          strategy: nextStrategy,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      applyResponse(data);
    } catch (err: any) {
      setError(err?.message || 'Execution failed');
    } finally {
      setRunning(false);
    }
  };

  const handleReset = async () => {
    setRunning(true);
    setError(null);
    try {
      const res = await fetch('/api/reset', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      applyResponse(data);
    } catch (err: any) {
      setError(err?.message || 'Reset failed');
    } finally {
      setRunning(false);
    }
  };

  const updateJobField = (index: number, field: keyof JobInput, value: string) => {
    setJobsDraft((prev) =>
      prev.map((j, idx) => {
        if (idx !== index) return j;
        if (field === 'name') return { ...j, name: value };
        const parsed = Math.max(field === 'r' ? 0 : 1, parseInt(value || '0', 10) || 0);
        return { ...j, [field]: parsed };
      })
    );
  };

  const addJob = () => {
    const nextNum = jobsDraft.length + 1;
    setJobsDraft((prev) => [...prev, { name: `j${nextNum}`, r: 0, p: 4, d: 12 }]);
  };

  const removeJob = (index: number) => {
    if (jobsDraft.length <= 1) return;
    setJobsDraft((prev) => prev.filter((_, idx) => idx !== index));
  };

  const refreshFiles = async () => {
    try {
      const res = await fetch('/api/files');
      if (res.ok) {
        const data = await res.json();
        setFiles(data.files);
        setArtifacts(data.artifacts);
      }
    } catch {
      // ignore transient error
    }
  };

  const pdfArtifact = artifacts.find((a) => a.name === 'EDF_Real_Time_Scheduling_3CPUs_Report.pdf');
  const g1Artifact = artifacts.find((a) => a.name === 'g_1.png');
  const g2Artifact = artifacts.find((a) => a.name === 'g_2.png');

  const isAr = lang === 'ar';
  const activeStratMeta = STRATEGY_DESCRIPTIONS[runData?.strategy || strategy];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Top Bar Contract: Exact 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-30 bg-white border-b border-slate-200">
        <div className="max-w-[1360px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            EDF Real-Time Studio
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a href="#jobs-section" className="hover:text-slate-900 hover:underline underline-offset-4 whitespace-nowrap shrink-0">
              {isAr ? 'المسألة والتحليل' : 'Problem & Proof'}
            </a>
            <a href="#gantt-section" className="hover:text-slate-900 hover:underline underline-offset-4 whitespace-nowrap shrink-0">
              {isAr ? 'مخططات جانت' : 'Gantt Charts'}
            </a>
            <a href="#terminal-section" className="hover:text-slate-900 hover:underline underline-offset-4 whitespace-nowrap shrink-0">
              {isAr ? 'الطرفية والملفات' : 'Terminal & Files'}
            </a>
            <a href="#report-section" className="hover:text-slate-900 hover:underline underline-offset-4 whitespace-nowrap shrink-0">
              {isAr ? 'التقرير النهائي' : 'PDF Report'}
            </a>
          </nav>

          <button
            type="button"
            disabled={running || loading}
            onClick={() => executeWithParams()}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5 shrink-0" />
            <span>
              {running
                ? isAr
                  ? 'جارٍ التنفيذ...'
                  : 'Running...'
                : isAr
                ? 'تشغيل main.py'
                : 'Run main.py'}
            </span>
          </button>
        </div>
      </header>

      <main id="top" className="max-w-[1360px] mx-auto px-6 py-8 space-y-10">
        {/* Hero / Header Summary & Workspace Toolbar */}
        <section className="space-y-6">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
            <div className="space-y-2 max-w-3xl">
              <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-900 text-balance">
                {isAr
                  ? 'مشروع نظم التشغيل: جدولة مهام الزمن الحقيقي (EDF) على 3 معالجات متماثلة'
                  : 'Operating Systems Mini Project: Scheduling Real-Time Jobs with EDF on 3 CPUs'}
              </h1>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 font-mono-tabular">
                <span>{runData ? `${runData.jobs.length} ${isAr ? 'مهام' : 'jobs'}` : '10 jobs'}</span>
                <span aria-hidden="true">·</span>
                <span>{baseCpus} identical CPUs</span>
                <span aria-hidden="true">·</span>
                <span>{isAr ? 'إسناد لأول معالج متاح' : 'First Available CPU'}</span>
                <span aria-hidden="true">·</span>
                <span>Python {runData?.pythonVersion || '3.11.2'}</span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1 p-1 bg-slate-100 border border-slate-200 rounded-lg">
                <button
                  type="button"
                  onClick={() => setLang('ar')}
                  className={`px-2.5 py-1 text-xs font-semibold rounded transition-colors whitespace-nowrap shrink-0 ${
                    lang === 'ar' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  العربية
                </button>
                <button
                  type="button"
                  onClick={() => setLang('en')}
                  className={`px-2.5 py-1 text-xs font-semibold rounded transition-colors whitespace-nowrap shrink-0 ${
                    lang === 'en' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  English
                </button>
              </div>

              <button
                type="button"
                disabled={running}
                onClick={handleReset}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                <span>{isAr ? 'استعادة المسألة الأصلية' : 'Reset Original Problem'}</span>
              </button>
            </div>
          </div>

          {error && (
            <div className="bg-red-50 border border-red-200 text-red-800 rounded-lg px-4 py-3 text-sm flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-red-700" />
              <span>{error}</span>
            </div>
          )}

          {/* 4-Column KPI Strip */}
          {loading || !runData ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {[0, 1, 2, 3].map((k) => (
                <div key={k} className="bg-white border border-slate-200 rounded-lg p-4 h-24 animate-pulse" />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-1">
                <div className="text-xs text-slate-500">
                  {isAr ? 'إجمالي العمل مقابل السعة (3 CPUs)' : 'Total Work vs Capacity (3 CPUs)'}
                </div>
                <div className="text-2xl font-bold text-slate-900 font-mono-tabular">
                  {runData.feasibility.totalWork} / {runData.feasibility.totalCapacity}{' '}
                  <span className="text-sm font-normal text-slate-500">{isAr ? 'وحدة' : 'units'}</span>
                </div>
                <div className="text-xs text-red-700 font-mono-tabular font-medium">
                  {runData.feasibility.capacityDeficit > 0
                    ? isAr
                      ? `عجز سعة = ${runData.feasibility.capacityDeficit} وحدة خلال [0, ${runData.feasibility.maxDeadline}]`
                      : `Deficit = ${runData.feasibility.capacityDeficit} units in [0, ${runData.feasibility.maxDeadline}]`
                    : isAr
                    ? 'السعة الإجمالية كافية'
                    : 'Aggregate capacity sufficient'}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-1">
                <div className="text-xs text-slate-500">
                  {isAr ? `المحاولة 1 — EDF على ${runData.attempt1.cpus} معالجات` : `Attempt 1 — EDF on ${runData.attempt1.cpus} CPUs`}
                </div>
                <div className="text-2xl font-bold text-slate-900 font-mono-tabular">
                  {runData.attempt1.makespan}{' '}
                  <span className="text-sm font-normal text-slate-500">{isAr ? 'وحدة' : 'units'}</span>
                </div>
                <div
                  className={`flex items-center gap-1.5 text-xs font-semibold ${
                    runData.attempt1.missed.length === 0 ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  {runData.attempt1.missed.length === 0 ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>{isAr ? 'ناجحة (0 فائت)' : 'Passed (0 missed)'}</span>
                    </>
                  ) : (
                    <>
                      <XCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {isAr
                          ? `فشل EDF (${runData.attempt1.missed.length} مهام فائتة)`
                          : `EDF Failed (${runData.attempt1.missed.length} missed)`}
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-1">
                <div className="text-xs text-slate-500">
                  {isAr ? `بعد الحل (${runData.solCpus} معالجات · ${runData.solutionJobs.length} مهام)` : `Solution (${runData.solCpus} CPUs · ${runData.solutionJobs.length} jobs)`}
                </div>
                <div className="text-2xl font-bold text-slate-900 font-mono-tabular">
                  {runData.solution.makespan}{' '}
                  <span className="text-sm font-normal text-slate-500">{isAr ? 'وحدة' : 'units'}</span>
                </div>
                <div
                  className={`flex items-center gap-1.5 text-xs font-semibold ${
                    runData.solution.missed.length === 0 ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  {runData.solution.missed.length === 0 ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>{isAr ? 'نجاح 100% (0 فائت)' : '100% Met (0 missed)'}</span>
                    </>
                  ) : (
                    <>
                      <XCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{`${runData.solution.missed.length} missed`}</span>
                    </>
                  )}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-1">
                <div className="text-xs text-slate-500">
                  {isAr ? 'المستند والرسوم التسليمية' : 'Deliverable Artifacts'}
                </div>
                <div className="text-2xl font-bold text-slate-900 font-mono-tabular">
                  {artifacts.length}{' '}
                  <span className="text-sm font-normal text-slate-500">{isAr ? 'ملفات' : 'files'}</span>
                </div>
                <div className="text-xs text-slate-600 font-mono-tabular truncate">
                  {artifacts.map((a) => `${a.name} (${a.sizeHuman})`).join(' · ')}
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Section 1: Problem Description, Job Table & Mathematical Proofs */}
        <section id="jobs-section" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <h2 className="font-display text-xl font-bold text-slate-900">
              {isAr ? '1. بيانات المهام وأسباب فشل EDF والحلول المقترحة' : '1. Job Set, Infeasibility Proof & Proposed Solutions'}
            </h2>

            <div className="flex flex-wrap items-center gap-3 text-xs">
              <label className="flex items-center gap-2 bg-white border border-slate-200 rounded-lg px-3 py-1.5">
                <span className="text-slate-600 font-medium">{isAr ? 'عدد المعالجات:' : 'CPUs:'}</span>
                <input
                  type="number"
                  min={1}
                  max={12}
                  value={baseCpus}
                  onChange={(e) => setBaseCpus(Math.max(1, Math.min(12, Number(e.target.value) || 1)))}
                  className="w-12 text-center font-mono-tabular font-semibold text-slate-900 border border-slate-200 rounded px-1 py-0.5"
                />
              </label>

              <label className="flex items-center gap-2 bg-white border border-slate-200 rounded-lg px-3 py-1.5">
                <span className="text-slate-600 font-medium">{isAr ? 'سياسة الجدولة:' : 'EDF Mode:'}</span>
                <select
                  value={mode}
                  onChange={(e) => {
                    const m = e.target.value as SchedulingMode;
                    setMode(m);
                    executeWithParams(jobsDraft, baseCpus, m, strategy);
                  }}
                  className="font-medium text-slate-900 bg-transparent focus:outline-none"
                >
                  <option value="non_preemptive">
                    {isAr ? 'إسناد لأول معالج متاح (Non-Preemptive EDF)' : 'First Available CPU (Non-Preemptive EDF)'}
                  </option>
                  <option value="preemptive">
                    {isAr ? 'EDF استباقي (Preemptive)' : 'Preemptive EDF (1 CPU/job)'}
                  </option>
                  <option value="edf_main">
                    {isAr ? 'تقطيع مرن (Moldable Slice EDF)' : 'Moldable Unit-Slice EDF'}
                  </option>
                </select>
              </label>

              <label className="flex items-center gap-2 bg-white border border-slate-200 rounded-lg px-3 py-1.5">
                <span className="text-slate-600 font-medium">{isAr ? 'الحل المقترح:' : 'Solution:'}</span>
                <select
                  value={strategy}
                  onChange={(e) => {
                    const s = e.target.value as SolutionStrategy;
                    setStrategy(s);
                    executeWithParams(jobsDraft, baseCpus, mode, s);
                  }}
                  className="font-semibold text-blue-800 bg-transparent focus:outline-none"
                >
                  <option value="deadline_relaxation">
                    {isAr ? '1) تمديد المواعيد النهائية (3 CPUs)' : '1) Deadline Relaxation (3 CPUs)'}
                  </option>
                  <option value="admission_control">
                    {isAr ? '2) استبعاد المهام المختنقة (3 CPUs)' : '2) Admission Control / Shedding (3 CPUs)'}
                  </option>
                  <option value="burst_compression">
                    {isAr ? '3) ضغط زمن التنفيذ (3 CPUs)' : '3) Burst Compression (3 CPUs)'}
                  </option>
                  <option value="add_cpu_moldable">
                    {isAr ? '4) إضافة معالج رابع (4 CPUs)' : '4) Add 4th CPU (Hardware Scaling)'}
                  </option>
                </select>
              </label>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            {/* Editable Job Table */}
            <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                <span className="text-sm font-semibold text-slate-900">
                  {isAr ? 'المهام الأصلية (r, p, d)' : 'Original Input Jobs (r, p, d)'}
                </span>
                <button
                  type="button"
                  onClick={addJob}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded transition-colors whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5 shrink-0" />
                  <span>{isAr ? 'إضافة مهمة' : 'Add Job'}</span>
                </button>
              </div>

              <div className="overflow-x-auto flex-1" dir="ltr">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <th className="py-2 px-3 text-left font-semibold">Job</th>
                      <th className="py-2 px-3 text-right font-semibold">Release (r)</th>
                      <th className="py-2 px-3 text-right font-semibold">Burst (p)</th>
                      <th className="py-2 px-3 text-right font-semibold">Deadline (d)</th>
                      <th className="py-2 px-3 text-right font-semibold">Window (d-r)</th>
                      <th className="py-2 px-3 text-center font-semibold w-10"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono-tabular">
                    {jobsDraft.map((job, idx) => {
                      const win = job.d - job.r;
                      const impossible = win < job.p;
                      return (
                        <tr key={idx} className="hover:bg-slate-50">
                          <td className="py-1.5 px-3">
                            <input
                              type="text"
                              value={job.name}
                              onChange={(e) => updateJobField(idx, 'name', e.target.value)}
                              className="w-14 font-semibold text-slate-900 bg-transparent border border-slate-200 rounded px-2 py-1 focus:border-blue-600 focus:outline-none"
                            />
                          </td>
                          <td className="py-1.5 px-3 text-right">
                            <input
                              type="number"
                              min={0}
                              value={job.r}
                              onChange={(e) => updateJobField(idx, 'r', e.target.value)}
                              className="w-14 text-right text-slate-800 bg-transparent border border-slate-200 rounded px-2 py-1 focus:border-blue-600 focus:outline-none"
                            />
                          </td>
                          <td className="py-1.5 px-3 text-right">
                            <input
                              type="number"
                              min={1}
                              value={job.p}
                              onChange={(e) => updateJobField(idx, 'p', e.target.value)}
                              className="w-14 text-right text-slate-800 bg-transparent border border-slate-200 rounded px-2 py-1 focus:border-blue-600 focus:outline-none"
                            />
                          </td>
                          <td className="py-1.5 px-3 text-right">
                            <input
                              type="number"
                              min={1}
                              value={job.d}
                              onChange={(e) => updateJobField(idx, 'd', e.target.value)}
                              className="w-14 text-right text-slate-800 bg-transparent border border-slate-200 rounded px-2 py-1 focus:border-blue-600 focus:outline-none"
                            />
                          </td>
                          <td
                            className={`py-1.5 px-3 text-right font-semibold ${
                              impossible ? 'text-red-700' : 'text-slate-600'
                            }`}
                          >
                            {win} {impossible ? `(< p=${job.p})` : ''}
                          </td>
                          <td className="py-1.5 px-3 text-center">
                            <button
                              type="button"
                              onClick={() => removeJob(idx)}
                              disabled={jobsDraft.length <= 1}
                              title={isAr ? 'حذف' : 'Remove'}
                              className="p-1 text-slate-400 hover:text-red-600 disabled:opacity-30"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Mathematical Proofs & Selected Solution Summary */}
            <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between space-y-4">
              {runData && (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <h3 className="text-sm font-semibold text-slate-900">
                      {isAr ? 'الإثبات الرياضي لاستحالة الجدولة الأصلية على 3 معالجات' : 'Mathematical Proof of Original Infeasibility on 3 CPUs'}
                    </h3>
                    <ul className="space-y-2 text-xs text-slate-700 leading-relaxed">
                      {runData.feasibility.individuallyInfeasible.length > 0 && (
                        <li className="bg-red-50 border border-red-200 rounded p-2.5 text-red-900">
                          <span className="font-semibold">
                            {isAr ? '1) استحالة فردية (r + p > d): ' : '1) Individual Infeasibility (r + p > d): '}
                          </span>
                          <span className="font-mono-tabular">
                            {runData.feasibility.individuallyInfeasible
                              .map((x) => `${x.name}: [${x.r}, ${x.d}] window=${x.window} < p=${x.p}`)
                              .join(' · ')}
                          </span>
                        </li>
                      )}
                      <li className="bg-slate-50 border border-slate-200 rounded p-2.5">
                        <span className="font-semibold text-slate-900">
                          {isAr ? '2) عجز السعة الكلية: ' : '2) Aggregate Capacity Deficit: '}
                        </span>
                        <span className="font-mono-tabular">
                          {isAr
                            ? `مجموع العمل = ${runData.feasibility.totalWork} وحدة، بينما أقصى سعة لـ ${runData.baseCpus} معالجات حتى d=${runData.feasibility.maxDeadline} هي ${runData.feasibility.totalCapacity} وحدة (عجز ${runData.feasibility.capacityDeficit} وحدة).`
                            : `Total work = ${runData.feasibility.totalWork} units > ${runData.baseCpus} × ${runData.feasibility.maxDeadline} = ${runData.feasibility.totalCapacity} max CPU-units (deficit = ${runData.feasibility.capacityDeficit}).`}
                        </span>
                      </li>
                      <li className="bg-slate-50 border border-slate-200 rounded p-2.5">
                        <span className="font-semibold text-slate-900">
                          {isAr ? '3) الحجب غير الاستباقي: ' : '3) Non-Preemptive Blocking: '}
                        </span>
                        <span>
                          {isAr
                            ? 'عند t=1 تنشغل المعالجات الثلاثة بمهام j1 وj7 وj4 حتى t=6، فتصل j6 عند t=2 بموعد d=5 وتنتظر حتى t=6 فتتجاوز موعدها.'
                            : 'At t=1 all 3 CPUs become occupied until t=6, blocking j6 (r=2, p=2, d=5) past its deadline.'}
                        </span>
                      </li>
                    </ul>
                  </div>

                  {/* Applied Solution Explanation & Diff */}
                  <div className="border-t border-slate-200 pt-3 space-y-2">
                    <h3 className="text-sm font-semibold text-blue-900">
                      {isAr
                        ? `الحل المطبق على مجموعة المهام: ${activeStratMeta.arTitle}`
                        : `Applied Solution: ${activeStratMeta.enTitle}`}
                    </h3>
                    <p className="text-xs text-slate-700 leading-relaxed">
                      {isAr ? activeStratMeta.arDetail : activeStratMeta.enDetail}
                    </p>

                    {runData.droppedJobs.length > 0 && (
                      <div className="text-xs font-mono-tabular text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2">
                        {isAr ? 'المهام المستبعدة / المؤجلة:' : 'Deferred / Shed Jobs:'}{' '}
                        <span className="font-semibold">{runData.droppedJobs.join(', ')}</span>
                      </div>
                    )}

                    {/* Compact Diff of Modified Jobs */}
                    {runData.strategy !== 'add_cpu_moldable' && (
                      <div className="bg-emerald-50/70 border border-emerald-200 rounded p-2.5 text-xs font-mono-tabular text-emerald-950">
                        <div className="font-semibold mb-1">
                          {isAr ? 'التعديلات المطبقة على مجموعة المهام:' : 'Exact Modifications Applied to Job Set:'}
                        </div>
                        <div className="flex flex-wrap gap-x-4 gap-y-1">
                          {runData.solutionJobs.map((sj) => {
                            const orig = runData.jobs.find((oj) => oj.name === sj.name);
                            if (!orig) return null;
                            const diffs: string[] = [];
                            if (orig.d !== sj.d) diffs.push(`d: ${orig.d}→${sj.d}`);
                            if (orig.p !== sj.p) diffs.push(`p: ${orig.p}→${sj.p}`);
                            if (orig.r !== sj.r) diffs.push(`r: ${orig.r}→${sj.r}`);
                            if (diffs.length === 0) return null;
                            return (
                              <span key={sj.name}>
                                <strong>{sj.name}</strong> ({diffs.join(', ')})
                              </span>
                            );
                          })}
                          {runData.droppedJobs.length > 0 && (
                            <span>
                              {isAr ? 'استبعاد:' : 'Dropped:'} {runData.droppedJobs.join(', ')}
                            </span>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Section 2: Gantt Charts & Verification Tables */}
        {runData && (
          <section id="gantt-section" className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <h2 className="font-display text-xl font-bold text-slate-900">
                {isAr
                  ? '2. مخططات جانت وجداول التحقق (قبل الحل وبعد الحل)'
                  : '2. Gantt Charts & Verification Tables (Before & After Solution)'}
              </h2>

              <div className="flex items-center gap-1 p-1 bg-slate-100 border border-slate-200 rounded-lg">
                <button
                  type="button"
                  onClick={() => setChartView('interactive')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors whitespace-nowrap shrink-0 ${
                    chartView === 'interactive'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {isAr ? 'مخطط تفاعلي مباشر' : 'Interactive Timeline'}
                </button>
                <button
                  type="button"
                  onClick={() => setChartView('png')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors whitespace-nowrap shrink-0 ${
                    chartView === 'png'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {isAr ? 'صور PNG المولّدة (g_1 / g_2)' : 'Rendered PNGs (g_1 / g_2)'}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
              <InteractiveGantt
                title={`Attempt 1: EDF on ${runData.attempt1.cpus} CPUs (${runData.attempt1.missed.length} missed)`}
                attempt={runData.attempt1}
                jobs={runData.jobs}
                pngUrl={g1Artifact?.url}
                viewMode={chartView}
                lang={lang}
              />
              <InteractiveGantt
                title={`Solution (${STRATEGY_DESCRIPTIONS[runData.strategy].enTitle}): ${runData.solution.cpus} CPUs`}
                attempt={runData.solution}
                jobs={runData.solutionJobs}
                pngUrl={g2Artifact?.url}
                viewMode={chartView}
                lang={lang}
              />
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
              <VerificationTables
                title={
                  isAr
                    ? `المحاولة 1 — EDF على ${runData.attempt1.cpus} معالجات (قبل الحل)`
                    : `Attempt 1 — EDF on ${runData.attempt1.cpus} CPUs (Original)`
                }
                attempt={runData.attempt1}
                lang={lang}
              />
              <VerificationTables
                title={
                  isAr
                    ? `بعد الحل — ${activeStratMeta.arTitle}`
                    : `After Solution — ${activeStratMeta.enTitle}`
                }
                attempt={runData.solution}
                lang={lang}
              />
            </div>
          </section>
        )}

        {/* Section 3: Real Terminal Execution & File Tree */}
        {runData && (
          <section id="terminal-section" className="space-y-4">
            <h2 className="font-display text-xl font-bold text-slate-900">
              {isAr
                ? '3. الطرفية الحقيقية وهيكل ملفات المشروع'
                : '3. Real Process Terminal & Project Repository'}
            </h2>
            <TerminalAndFiles
              logs={runData.logs}
              command={runData.command}
              durationMs={runData.durationMs}
              exitCode={runData.exitCode}
              files={files}
              lang={lang}
              onArtifactsRefresh={refreshFiles}
            />
          </section>
        )}

        {/* Section 4: Real PDF Report Viewer */}
        <section id="report-section" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-xl font-bold text-slate-900">
                {isAr
                  ? '4. التقرير الأكاديمي الكامل للتسليم (output/EDF_Real_Time_Scheduling_3CPUs_Report.pdf)'
                  : '4. Final Submission PDF Report (output/EDF_Real_Time_Scheduling_3CPUs_Report.pdf)'}
              </h2>
              <p className="text-xs text-slate-500 mt-1 font-mono-tabular">
                {pdfArtifact
                  ? isAr
                    ? `output/EDF_Real_Time_Scheduling_3CPUs_Report.pdf · ${pdfArtifact.sizeHuman} · 5 صفحات (المسألة والإثبات، المحاولة 1 + g_1، الحل والمقارنة، إعادة الجدولة + g_2، الخلاصة التنفيذية)`
                    : `output/EDF_Real_Time_Scheduling_3CPUs_Report.pdf · ${pdfArtifact.sizeHuman} · 5 pages (Problem & Proof, Attempt 1 + g_1, Solution & Comparison, Reschedule + g_2, Executive Summary)`
                  : 'output/EDF_Real_Time_Scheduling_3CPUs_Report.pdf'}
              </p>
            </div>

            {pdfArtifact && (
              <div className="flex items-center gap-3">
                <a
                  href={pdfArtifact.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                  <span>{isAr ? 'فتح في نافذة مستقلة' : 'Open PDF'}</span>
                </a>
                <a
                  href={`/api/output/EDF_Real_Time_Scheduling_3CPUs_Report.pdf?download=1`}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span>{isAr ? 'تنزيل EDF_Real_Time_Scheduling_3CPUs_Report.pdf' : 'Download EDF_Real_Time_Scheduling_3CPUs_Report.pdf'}</span>
                </a>
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {pdfArtifact ? (
              <iframe
                key={pdfArtifact.url}
                src={pdfArtifact.url}
                title="EDF Generated PDF Report"
                className="w-full h-[640px] border-0"
              />
            ) : (
              <div className="p-12 text-center text-sm text-slate-500 flex flex-col items-center gap-2">
                <FileText className="w-8 h-8 text-slate-400" />
                <span>{isAr ? 'لم يتم إنشاء ملف PDF بعد.' : 'PDF report not generated yet.'}</span>
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
