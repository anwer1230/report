import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FileSearch,
  FileText,
  Layers,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  DetectorEngineId,
  EngineVerificationResult,
  FlaggedQuoteItem,
  UnifiedPlagiarismResponse,
} from '../types';

export type DetectorSubView = 'unified' | DetectorEngineId;

interface PlagiarismSuiteProps {
  lang: 'ar' | 'en';
  reportData: UnifiedPlagiarismResponse | null;
  analyzing: boolean;
  analyzeError: string | null;
  activeView: DetectorSubView;
  onChangeView: (view: DetectorSubView) => void;
  onRunEngines: (engines: DetectorEngineId[], customText?: string) => void;
}

export function DetectorEngineIcon({
  engine,
  size = 'md',
}: {
  engine: DetectorEngineId;
  size?: 'sm' | 'md' | 'lg';
}) {
  const dim =
    size === 'sm' ? 'w-4 h-4' : size === 'lg' ? 'w-7 h-7' : 'w-5 h-5';

  if (engine === 'intenta') {
    return (
      <span
        className={`inline-flex items-center justify-center rounded-md bg-indigo-600 text-white shrink-0 ${
          size === 'sm' ? 'p-0.5' : size === 'lg' ? 'p-1.5' : 'p-1'
        }`}
        title="Intenta (intenta.ai)"
      >
        <svg className={dim} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
          <path d="M12 2L4 5.5v6c0 5 3.4 9.6 8 10.5 4.6-.9 8-5.5 8-10.5v-6L12 2z" />
          <circle cx="11.5" cy="11.5" r="3.2" />
          <path d="M14 14l2.5 2.5" />
        </svg>
      </span>
    );
  }

  if (engine === 'zerogpt') {
    return (
      <span
        className={`inline-flex items-center justify-center rounded-md bg-emerald-600 text-white shrink-0 ${
          size === 'sm' ? 'p-0.5' : size === 'lg' ? 'p-1.5' : 'p-1'
        }`}
        title="ZeroGPT (zerogpt.com)"
      >
        <svg className={dim} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
          <circle cx="12" cy="12" r="9" />
          <path d="M7.5 12h2.5l1.5-4 2 8 1.5-4h2" />
        </svg>
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center justify-center rounded-md bg-sky-600 text-white shrink-0 ${
        size === 'sm' ? 'p-0.5' : size === 'lg' ? 'p-1.5' : 'p-1'
      }`}
      title="Getsolved (getsolved.ai)"
    >
      <svg className={dim} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
        <path d="M9 11l3 3L22 4" />
        <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
      </svg>
    </span>
  );
}

export function getEngineDisplayMeta(engine: DetectorEngineId) {
  switch (engine) {
    case 'intenta':
      return {
        name: 'Intenta',
        sub: 'intenta.ai',
        accentBorder: 'border-indigo-200',
        accentBg: 'bg-indigo-50',
        accentText: 'text-indigo-800',
        barColor: 'bg-indigo-600',
      };
    case 'zerogpt':
      return {
        name: 'ZeroGPT',
        sub: 'zerogpt.com',
        accentBorder: 'border-emerald-200',
        accentBg: 'bg-emerald-50',
        accentText: 'text-emerald-800',
        barColor: 'bg-emerald-600',
      };
    case 'getsolved':
      return {
        name: 'Getsolved',
        sub: 'getsolved.ai',
        accentBorder: 'border-sky-200',
        accentBg: 'bg-sky-50',
        accentText: 'text-sky-800',
        barColor: 'bg-sky-600',
      };
  }
}

function getScoreBadgeClasses(score: number) {
  if (score < 15) return 'bg-emerald-50 text-emerald-800 border-emerald-200';
  if (score < 40) return 'bg-amber-50 text-amber-800 border-amber-200';
  return 'bg-rose-50 text-rose-800 border-rose-200';
}

export const PlagiarismSuite: React.FC<PlagiarismSuiteProps> = ({
  lang,
  reportData,
  analyzing,
  analyzeError,
  activeView,
  onChangeView,
  onRunEngines,
}) => {
  const isAr = lang === 'ar';
  const [quoteFilter, setQuoteFilter] = useState<'all' | DetectorEngineId>('all');
  const [showDocHighlights, setShowDocHighlights] = useState<boolean>(false);
  const [customMode, setCustomMode] = useState<boolean>(false);
  const [customText, setCustomText] = useState<string>('');

  const engineMap = useMemo(() => {
    const m = new Map<DetectorEngineId, EngineVerificationResult>();
    for (const e of reportData?.engines || []) {
      m.set(e.engine, e);
    }
    return m;
  }, [reportData]);

  const filteredMergedQuotes = useMemo(() => {
    if (!reportData) return [];
    if (quoteFilter === 'all') return reportData.mergedQuotes;
    return reportData.mergedQuotes.filter((mq) =>
      mq.detections.some((d) => d.engine === quoteFilter)
    );
  }, [reportData, quoteFilter]);

  const sentenceDetectionLookup = useMemo(() => {
    const map = new Map<number, FlaggedQuoteItem[]>();
    if (!reportData) return map;
    for (const mq of reportData.mergedQuotes) {
      map.set(mq.sentenceId, mq.detections);
    }
    return map;
  }, [reportData]);

  const triggerScan = (targets: DetectorEngineId[]) => {
    onRunEngines(targets, customMode && customText.trim() ? customText.trim() : undefined);
  };

  const renderSingleEngineView = (engineId: DetectorEngineId) => {
    const res = engineMap.get(engineId);
    const meta = getEngineDisplayMeta(engineId);

    if (!res) {
      return (
        <div className="bg-white border border-edf-border rounded-lg p-8 text-center space-y-3">
          <div className="flex justify-center">
            <DetectorEngineIcon engine={engineId} size="lg" />
          </div>
          <h3 className="text-sm font-bold text-edf-navy">
            {isAr ? `واجهة فحص ${meta.name}` : `${meta.name} Verification Interface`}
          </h3>
          <p className="text-xs text-edf-muted max-w-md mx-auto">
            {isAr
              ? `لم يتم تشغيل الفحص عبر ${meta.name} بعد. اضغط على الزر أدناه لفحص ملف التقرير الحالي.`
              : `No scan has been run on ${meta.name} yet. Click below to verify the PDF report.`}
          </p>
          <button
            type="button"
            disabled={analyzing}
            onClick={() => triggerScan([engineId])}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-edf-blue hover:bg-edf-navy rounded-lg transition cursor-pointer disabled:opacity-50"
          >
            <FileSearch className="w-4 h-4" />
            <span>{isAr ? `تشغيل الفحص في ${meta.name}` : `Run ${meta.name} Scan`}</span>
          </button>
        </div>
      );
    }

    return (
      <div className="space-y-4">
        {/* بطاقة النتيجة الخاصة بالمحرك */}
        <div className={`bg-white border ${meta.accentBorder} rounded-lg p-4 space-y-4`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <DetectorEngineIcon engine={engineId} size="lg" />
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-edf-navy">{res.engineName}</h3>
                  <span className="text-[11px] font-mono-tabular text-edf-muted">({res.referenceUrl})</span>
                </div>
                <p className="text-xs text-edf-muted mt-0.5">
                  {isAr ? res.methodologyNoteAr : res.methodologyNoteEn}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className={`px-3.5 py-2 rounded-lg border text-center ${getScoreBadgeClasses(res.overallScore)}`}>
                <div className="text-xl font-bold font-mono-tabular leading-none">
                  {res.overallScore}%
                </div>
                <div className="text-[10px] font-semibold mt-1">
                  {isAr ? 'نسبة الاقتباس / الأنماط' : 'Detection Score'}
                </div>
              </div>
              <button
                type="button"
                disabled={analyzing}
                onClick={() => triggerScan([engineId])}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-edf-navy bg-slate-100 hover:bg-slate-200 rounded-lg transition cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${analyzing ? 'animate-spin' : ''}`} />
                <span>{isAr ? 'إعادة الفحص' : 'Re-check'}</span>
              </button>
            </div>
          </div>

          {/* شريط التفصيل الإحصائي الحقيقي الخاص بهذه الوظيفة */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5">
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
              <div className="text-[10px] text-edf-muted">{isAr ? 'بشري أصيل' : 'Human Original'}</div>
              <div className="text-sm font-bold text-emerald-700 font-mono-tabular mt-0.5">{res.humanScore}%</div>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
              <div className="text-[10px] text-edf-muted">{isAr ? 'تطابق اقتباس خارجي' : 'Web / Overlap'}</div>
              <div className="text-sm font-bold text-edf-navy font-mono-tabular mt-0.5">{res.plagiarismScore}%</div>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
              <div className="text-[10px] text-edf-muted">{isAr ? 'الجمل المعلّمة' : 'Flagged Sentences'}</div>
              <div className="text-sm font-bold text-edf-navy font-mono-tabular mt-0.5">
                {res.flaggedSentencesCount} / {res.analyzedSentencesCount}
              </div>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
              <div className="text-[10px] text-edf-muted">{isAr ? 'الحيرة اللغوية (Perplexity)' : 'Perplexity'}</div>
              <div className="text-sm font-bold text-edf-navy font-mono-tabular mt-0.5">{res.metrics.perplexity}</div>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
              <div className="text-[10px] text-edf-muted">{isAr ? 'التباين (Burstiness)' : 'Burstiness'}</div>
              <div className="text-sm font-bold text-edf-navy font-mono-tabular mt-0.5">{res.metrics.burstiness}%</div>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
              <div className="text-[10px] text-edf-muted">{isAr ? 'تنوع المفردات (TTR)' : 'Lexical TTR'}</div>
              <div className="text-sm font-bold text-edf-navy font-mono-tabular mt-0.5">{res.metrics.lexicalDiversity}%</div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-xs">
            <div className="flex items-center gap-2">
              {res.verdict === 'human_clean' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              )}
              <span className="font-semibold text-edf-navy">
                {isAr ? res.verdictAr : res.verdictEn}
              </span>
            </div>
            {/* أيقونة الوظيفة أسفل النتيجة للتأكيد البصري */}
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-edf-muted">
              <DetectorEngineIcon engine={engineId} size="sm" />
              <span>{meta.name}</span>
            </div>
          </div>
        </div>

        {/* مصادر الويب المرتبطة (لـ Intenta و Getsolved) */}
        {res.webSources.length > 0 && (
          <div className="bg-white border border-edf-border rounded-lg p-3.5 space-y-2">
            <h4 className="text-xs font-bold text-edf-navy">
              {isAr ? 'مصادر الويب المفحوصة عبر البحث المباشر:' : 'Web Index Sources Checked:'}
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {res.webSources.map((src, idx) => (
                <a
                  key={`${src.url}-${idx}`}
                  href={src.url}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border border-slate-200 hover:bg-slate-50 text-xs text-edf-blue transition"
                >
                  <span className="truncate">{src.title}</span>
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                </a>
              ))}
            </div>
          </div>
        )}

        {/* الاقتباسات والعبارات المعلّمة بالضبط في هذه الوظيفة */}
        <div className="bg-white border border-edf-border rounded-lg p-3.5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs sm:text-sm font-bold text-edf-navy">
              {isAr
                ? `العبارات والاقتباسات المرصودة في ${meta.name} (${res.flaggedQuotes.length})`
                : `Exact Flagged Quotes in ${meta.name} (${res.flaggedQuotes.length})`}
            </h4>
          </div>

          {res.flaggedQuotes.length === 0 ? (
            <div className="p-6 text-center rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs space-y-1.5">
              <CheckCircle2 className="w-6 h-6 text-emerald-600 mx-auto" />
              <div className="font-bold">
                {isAr
                  ? `لم يرصد ${meta.name} أي اقتباسات أو جمل آلية تتجاوز حد الاشتباه.`
                  : `${meta.name} detected 0 flagged quotes or AI-template sentences.`}
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {res.flaggedQuotes.map((q) => (
                <div
                  key={q.id}
                  className="border border-slate-200 rounded-lg p-3 bg-slate-50/70 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-mono-tabular font-semibold px-2 py-0.5 rounded bg-slate-200 text-slate-800">
                      {isAr ? `صفحة ${q.page} · جملة #${q.sentenceId}` : `Page ${q.page} · Sentence #${q.sentenceId}`}
                    </span>
                    <span className={`text-[11px] font-bold font-mono-tabular px-2 py-0.5 rounded border ${getScoreBadgeClasses(q.score)}`}>
                      {q.score}%
                    </span>
                  </div>

                  <blockquote
                    dir="ltr"
                    className="text-xs font-mono-tabular bg-white border border-slate-200 rounded p-2.5 text-slate-900 leading-relaxed"
                  >
                    “{q.quote}”
                  </blockquote>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {q.tags.map((tg, i) => (
                      <span
                        key={i}
                        className="text-[10px] font-semibold px-2 py-0.5 rounded bg-amber-100 text-amber-900"
                      >
                        {tg}
                      </span>
                    ))}
                  </div>

                  <div className="text-xs text-slate-700">
                    <span className="font-semibold">{isAr ? 'السبب: ' : 'Cause: '}</span>
                    {isAr ? q.reasonAr : q.reason}
                  </div>

                  {q.humanFixHint && (
                    <div className="text-[11px] text-emerald-800 bg-emerald-50 border border-emerald-200 rounded px-2.5 py-1.5">
                      <span className="font-semibold">{isAr ? 'مقترح المعالجة: ' : 'Human Rewrite Hint: '}</span>
                      {q.humanFixHint}
                    </div>
                  )}

                  {q.sourceUrl && (
                    <a
                      href={q.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-edf-blue hover:underline"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>{q.sourceTitle || q.sourceUrl}</span>
                    </a>
                  )}

                  {/* أيقونة الوظيفة تحت الاقتباس */}
                  <div className="pt-1.5 border-t border-slate-200/80 flex items-center gap-2 text-[11px] text-edf-muted">
                    <DetectorEngineIcon engine={q.engine} size="sm" />
                    <span className="font-semibold text-edf-navy">{meta.name}</span>
                    <span>({meta.sub})</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* شريط التحكم العلوي للوظائف الثلاث */}
      <div className="bg-white border border-edf-border rounded-lg p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xs sm:text-sm font-bold text-edf-navy flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-edf-blue shrink-0" />
              <span>
                {isAr
                  ? 'منظومة فحص الانتحال وكشف الاقتباس (Intenta · ZeroGPT · Getsolved)'
                  : 'Plagiarism & AI Detection Suite (Intenta · ZeroGPT · Getsolved)'}
              </span>
            </h2>
            <p className="text-[11px] text-edf-muted mt-0.5">
              {isAr
                ? 'فحص فعلي وحتمي لنص تقرير EDF المستخرج من PDF عبر خوارزميات Perplexity وBurstiness وبحث الويب المباشر وتدقيق الجمل.'
                : 'Deterministic analysis of extracted PDF prose using Shannon entropy, Perplexity, Burstiness (σ/μ), 5-gram overlap, and live web search grounding.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={analyzing}
              onClick={() => triggerScan(['intenta', 'zerogpt', 'getsolved'])}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-edf-blue hover:bg-edf-navy rounded-lg transition cursor-pointer disabled:opacity-50"
            >
              <Sparkles className={`w-3.5 h-3.5 ${analyzing ? 'animate-spin' : ''}`} />
              <span>
                {analyzing
                  ? isAr
                    ? 'جارٍ الفحص الفعلي عبر الثلاث وظائف...'
                    : 'Running All 3 Engines...'
                  : isAr
                  ? 'فحص التقرير بالثلاث وظائف معاً'
                  : 'Verify with All 3 Engines'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setCustomMode((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-edf-navy bg-slate-100 hover:bg-slate-200 rounded-lg transition cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>{customMode ? (isAr ? 'استخدام ملف PDF' : 'Use PDF Report') : isAr ? 'فحص نص مخصص' : 'Test Custom Text'}</span>
            </button>
          </div>
        </div>

        {customMode && (
          <div className="space-y-2 pt-2 border-t border-slate-200">
            <textarea
              dir="auto"
              rows={4}
              value={customText}
              onChange={(e) => setCustomText(e.target.value)}
              placeholder={
                isAr
                  ? 'الصق أي نص هنا لاختباره بالثلاث وظائف، أو اتركه فارغاً لفحص التقرير PDF...'
                  : 'Paste custom text to scan with all 3 detectors, or switch back to the generated PDF...'
              }
              className="w-full rounded-lg border border-slate-300 p-2.5 text-xs font-mono-tabular focus:outline-none focus:ring-2 focus:ring-edf-blue"
            />
          </div>
        )}

        {/* أزرار التبديل بين الواجهة الموحدة وواجهات كل وظيفة منفصلة */}
        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-200">
          <button
            type="button"
            onClick={() => onChangeView('unified')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
              activeView === 'unified'
                ? 'bg-edf-navy text-white'
                : 'bg-slate-100 text-edf-text hover:bg-slate-200'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>{isAr ? 'الواجهة الموحدة (الثلاث وظائف)' : 'Unified 3-Engine View'}</span>
          </button>

          {(['intenta', 'zerogpt', 'getsolved'] as DetectorEngineId[]).map((eng) => {
            const meta = getEngineDisplayMeta(eng);
            const active = activeView === eng;
            const res = engineMap.get(eng);
            return (
              <button
                key={eng}
                type="button"
                onClick={() => onChangeView(eng)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer border ${
                  active
                    ? 'bg-white border-edf-blue text-edf-navy ring-1 ring-edf-blue shadow-2xs'
                    : 'bg-slate-50 border-slate-200 text-edf-text hover:bg-slate-100'
                }`}
              >
                <DetectorEngineIcon engine={eng} size="sm" />
                <span>{meta.name}</span>
                {res && (
                  <span className="font-mono-tabular text-[11px] px-1.5 py-0.2 rounded bg-slate-200/80 text-slate-900">
                    {res.overallScore}%
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {analyzeError && (
        <div className="bg-rose-50 border border-rose-300 text-rose-900 rounded-lg p-3 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0" />
          <span>{analyzeError}</span>
        </div>
      )}

      {analyzing && !reportData && (
        <div className="bg-white border border-edf-border rounded-lg p-10 text-center space-y-2">
          <RefreshCw className="w-7 h-7 text-edf-blue animate-spin mx-auto" />
          <div className="text-sm font-bold text-edf-navy">
            {isAr
              ? 'جارٍ استخراج نصوص التقرير وتشغيل الفحص الفعلي...'
              : 'Extracting PDF text and running deterministic verification...'}
          </div>
          <div className="text-xs text-edf-muted">
            Intenta · ZeroGPT DeepAnalyse™ · Getsolved
          </div>
        </div>
      )}

      {!analyzing && !reportData && !analyzeError && (
        <div className="bg-white border border-edf-border rounded-lg p-8 text-center space-y-3">
          <ShieldCheck className="w-9 h-9 text-edf-blue mx-auto" />
          <h3 className="text-sm font-bold text-edf-navy">
            {isAr
              ? 'شارك التقرير من تبويب التقرير PDF أو ابدأ الفحص من هنا'
              : 'Share the PDF Report or Start Verification Here'}
          </h3>
          <p className="text-xs text-edf-muted max-w-lg mx-auto">
            {isAr
              ? 'يمكنك الضغط على "مشاركة التقرير" بجانب زر التنزيل واختيار أي وظيفة أو الثلاث وظائف معاً، أو الضغط هنا للفحص الفوري.'
              : 'Use "Share Report" next to the Download button to send the report to WhatsApp or any/all 3 detectors, or start scanning right here.'}
          </p>
          <div className="flex flex-wrap justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => triggerScan(['intenta', 'zerogpt', 'getsolved'])}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-edf-blue hover:bg-edf-navy rounded-lg transition cursor-pointer"
            >
              <Sparkles className="w-4 h-4" />
              <span>{isAr ? 'فحص شامل عبر الثلاث وظائف' : 'Run All 3 Detectors'}</span>
            </button>
          </div>
        </div>
      )}

      {/* العرض الموحد للثلاث وظائف */}
      {reportData && activeView === 'unified' && (
        <div className="space-y-4">
          {/* ملخص المستند المفحوص */}
          <div className="bg-slate-50 border border-edf-border rounded-lg px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-mono-tabular text-edf-navy">
              <FileText className="w-4 h-4 text-edf-blue" />
              <span className="font-semibold">{reportData.sourceLabel}</span>
              <span className="text-slate-400">|</span>
              <span>{reportData.pageCount} {isAr ? 'صفحات' : 'pages'}</span>
              <span className="text-slate-400">|</span>
              <span>{reportData.totalWords} {isAr ? 'كلمة' : 'words'}</span>
              <span className="text-slate-400">|</span>
              <span>{reportData.totalSentences} {isAr ? 'جملة نصية محللة' : 'prose sentences analyzed'}</span>
            </div>

            <button
              type="button"
              onClick={() => setShowDocHighlights((v) => !v)}
              className="text-xs font-semibold text-edf-blue hover:underline cursor-pointer"
            >
              {showDocHighlights
                ? isAr
                  ? 'إخفاء تظليل النص الكامل'
                  : 'Hide Highlighted Text'
                : isAr
                ? 'عرض النص المستخرج مع التظليل'
                : 'Show Highlighted Document Text'}
            </button>
          </div>

          {/* 3 بطاقات النتائج — كل نتيجة وتحتها أيقونة الوظيفة التي أظهرتها */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {(['intenta', 'zerogpt', 'getsolved'] as DetectorEngineId[]).map((engId) => {
              const res = engineMap.get(engId);
              const meta = getEngineDisplayMeta(engId);

              if (!res) {
                return (
                  <div
                    key={engId}
                    className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col justify-between gap-3"
                  >
                    <div className="text-xs text-edf-muted">
                      {isAr ? `لم يُفحص بعد عبر ${meta.name}` : `Not scanned with ${meta.name}`}
                    </div>
                    <div className="pt-2 border-t border-slate-100 flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <DetectorEngineIcon engine={engId} size="md" />
                        <span className="text-xs font-bold text-edf-navy">{meta.name}</span>
                      </div>
                      <button
                        type="button"
                        disabled={analyzing}
                        onClick={() => triggerScan([engId])}
                        className="text-xs font-semibold text-edf-blue hover:underline cursor-pointer"
                      >
                        {isAr ? 'فحص الآن' : 'Scan'}
                      </button>
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={engId}
                  className={`bg-white border ${meta.accentBorder} rounded-lg p-4 flex flex-col justify-between gap-3 shadow-2xs`}
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-[11px] font-semibold text-edf-muted">
                          {isAr ? 'نسبة الانتحال / الاقتباس' : 'Detection Result'}
                        </div>
                        <div className="text-3xl font-bold font-mono-tabular text-edf-navy mt-0.5">
                          {res.overallScore}%
                        </div>
                      </div>
                      <span
                        className={`text-[11px] font-bold px-2 py-1 rounded border ${getScoreBadgeClasses(
                          res.overallScore
                        )}`}
                      >
                        {isAr ? `${res.flaggedSentencesCount} / ${res.analyzedSentencesCount} جملة` : `${res.flaggedSentencesCount}/${res.analyzedSentencesCount} flagged`}
                      </span>
                    </div>

                    {/* شريط النسبة */}
                    <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className={`h-full ${meta.barColor} transition-all`}
                        style={{ width: `${Math.min(100, Math.max(2, res.overallScore))}%` }}
                      />
                    </div>

                    <div className="text-xs text-slate-700 font-medium">
                      {isAr ? res.verdictAr : res.verdictEn}
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 text-[11px] font-mono-tabular">
                      <div className="bg-slate-50 rounded px-2 py-1 border border-slate-200/70">
                        {isAr ? 'بشري:' : 'Human:'} <strong className="text-emerald-700">{res.humanScore}%</strong>
                      </div>
                      <div className="bg-slate-50 rounded px-2 py-1 border border-slate-200/70">
                        {engId === 'zerogpt'
                          ? `Perp: ${res.metrics.perplexity}`
                          : `${isAr ? 'تطابق ويب:' : 'Web:'} ${res.plagiarismScore}%`}
                      </div>
                    </div>
                  </div>

                  {/* أسفل النتيجة: أيقونة واسم الوظيفة بوضوح */}
                  <div className="pt-2.5 border-t border-slate-200 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <DetectorEngineIcon engine={engId} size="md" />
                      <div>
                        <div className="text-xs font-bold text-edf-navy leading-tight">{meta.name}</div>
                        <div className="text-[10px] text-edf-muted font-mono-tabular">{meta.sub}</div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onChangeView(engId)}
                      className="text-[11px] font-semibold text-edf-blue hover:underline cursor-pointer"
                    >
                      {isAr ? 'واجهة الوظيفة ←' : 'Open View →'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* عرض النص الكامل مع تظليل الجمل المعلّمة اختيارياً */}
          {showDocHighlights && (
            <div className="bg-white border border-edf-border rounded-lg p-4 space-y-3">
              <h4 className="text-xs sm:text-sm font-bold text-edf-navy">
                {isAr ? 'الجمل النصية المستخرجة من التقرير مع التظليل' : 'Extracted Prose Sentences with Highlights'}
              </h4>
              <div dir="ltr" className="space-y-1.5 text-xs font-mono-tabular max-h-72 overflow-y-auto pr-1">
                {reportData.sentences.map((s) => {
                  const dets = sentenceDetectionLookup.get(s.id) || [];
                  const isFlagged = dets.length > 0;
                  return (
                    <div
                      key={s.id}
                      className={`p-2 rounded border ${
                        isFlagged
                          ? 'bg-amber-50 border-amber-300 text-slate-900'
                          : 'bg-slate-50/50 border-slate-200 text-slate-700'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                        <span className="text-[10px] text-slate-500">
                          P{s.page} · #{s.id}
                        </span>
                        {isFlagged && (
                          <div className="flex items-center gap-1.5">
                            {dets.map((d) => (
                              <span key={d.id} className="inline-flex items-center gap-1 text-[10px] font-bold">
                                <DetectorEngineIcon engine={d.engine} size="sm" />
                                <span>{d.score}%</span>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      <div>{s.text}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* قسم الاقتباسات بالضبط مع أيقونة كل وظيفة أسفل كل اقتباس */}
          <div className="bg-white border border-edf-border rounded-lg p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs sm:text-sm font-bold text-edf-navy">
                {isAr
                  ? `الاقتباسات والعبارات المعلّمة بالضبط (${filteredMergedQuotes.length})`
                  : `Exact Flagged Quotes & Citations (${filteredMergedQuotes.length})`}
              </h3>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setQuoteFilter('all')}
                  className={`px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer ${
                    quoteFilter === 'all'
                      ? 'bg-edf-navy text-white'
                      : 'bg-slate-100 text-edf-text hover:bg-slate-200'
                  }`}
                >
                  {isAr ? 'الكل' : 'All'}
                </button>
                {(['intenta', 'zerogpt', 'getsolved'] as DetectorEngineId[]).map((eng) => (
                  <button
                    key={eng}
                    type="button"
                    onClick={() => setQuoteFilter(eng)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer ${
                      quoteFilter === eng
                        ? 'bg-edf-blue text-white'
                        : 'bg-slate-100 text-edf-text hover:bg-slate-200'
                    }`}
                  >
                    <DetectorEngineIcon engine={eng} size="sm" />
                    <span>{getEngineDisplayMeta(eng).name}</span>
                  </button>
                ))}
              </div>
            </div>

            {filteredMergedQuotes.length === 0 ? (
              <div className="p-6 text-center rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs space-y-1.5">
                <CheckCircle2 className="w-6 h-6 text-emerald-600 mx-auto" />
                <div className="font-bold">
                  {isAr
                    ? 'لم يتم رصد أي اقتباسات أو عبارات مسببة للانتحال في النطاق المحدد.'
                    : 'No flagged quotes detected in the selected scope.'}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {filteredMergedQuotes.map((item) => (
                  <div
                    key={item.sentenceId}
                    className="border border-slate-200 rounded-lg p-3.5 bg-slate-50/70 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-mono-tabular font-semibold px-2 py-0.5 rounded bg-slate-200 text-slate-800">
                        {isAr
                          ? `صفحة ${item.page} · جملة #${item.sentenceId}`
                          : `Page ${item.page} · Sentence #${item.sentenceId}`}
                      </span>
                      <span
                        className={`text-[11px] font-bold font-mono-tabular px-2 py-0.5 rounded border ${getScoreBadgeClasses(
                          item.maxScore
                        )}`}
                      >
                        {isAr ? `أعلى نسبة: ${item.maxScore}%` : `Peak: ${item.maxScore}%`}
                      </span>
                    </div>

                    {/* نص الاقتباس بالضبط */}
                    <blockquote
                      dir="ltr"
                      className="text-xs font-mono-tabular bg-white border border-slate-200 rounded p-2.5 text-slate-900 leading-relaxed"
                    >
                      “{item.quote}”
                    </blockquote>

                    {/* أسفل الاقتباس: تفاصيل كل وظيفة رصدته + أيقونتها */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                      {item.detections.map((det) => {
                        const dMeta = getEngineDisplayMeta(det.engine);
                        return (
                          <div
                            key={det.id}
                            className={`bg-white border ${dMeta.accentBorder} rounded-lg p-2.5 flex flex-col justify-between gap-2`}
                          >
                            <div className="space-y-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className={`text-xs font-bold font-mono-tabular ${dMeta.accentText}`}>
                                  {det.score}%
                                </span>
                                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                                  {det.tags[0] || det.category}
                                </span>
                              </div>
                              <div className="text-[11px] text-slate-700 leading-snug">
                                {isAr ? det.reasonAr : det.reason}
                              </div>
                              {det.sourceUrl && (
                                <a
                                  href={det.sourceUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 text-[10px] text-edf-blue hover:underline"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                  <span className="truncate">{det.sourceTitle || 'Source'}</span>
                                </a>
                              )}
                            </div>

                            {/* أيقونة الوظيفة أسفل النتيجة */}
                            <div className="pt-1.5 border-t border-slate-100 flex items-center gap-1.5">
                              <DetectorEngineIcon engine={det.engine} size="sm" />
                              <span className="text-[11px] font-bold text-edf-navy">{dMeta.name}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* واجهة خاصة لكل وظيفة عند اختيارها */}
      {activeView !== 'unified' && renderSingleEngineView(activeView)}
    </div>
  );
};
