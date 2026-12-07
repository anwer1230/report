import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { DetectorId, FlaggedExcerpt } from './detectorEngine.js';

let _aiClient: GoogleGenAI | null = null;
let _aiClientKey = '';
let _geminiUnavailableUntil = 0;

function getAiClient(): GoogleGenAI | null {
  if (Date.now() < _geminiUnavailableUntil) return null;
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  if (!_aiClient || _aiClientKey !== apiKey) {
    _aiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });
    _aiClientKey = apiKey;
  }
  return _aiClient;
}

export interface RemediationProposal {
  id: string;
  remediationMethodAr: string;
  remediationMethodEn: string;
  proposedText: string;
}

function normalizeWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

export function applyTextReplacements(
  fullText: string,
  fixes: Array<{ originalText: string; proposedText: string }>
): { updatedText: string; appliedCount: number } {
  let current = fullText;
  let appliedCount = 0;
  const ordered = [...fixes].sort((a, b) => (b.originalText?.length || 0) - (a.originalText?.length || 0));
  const appliedOriginals: string[] = [];

  for (const fix of ordered) {
    const orig = String(fix.originalText || '').trim();
    const repl = String(fix.proposedText || '').trim();
    if (!orig || !repl || orig === repl) continue;
    const normOrig = orig.replace(/\s+/g, ' ').trim();
    if (appliedOriginals.some((prev) => prev.includes(normOrig) || normOrig.includes(prev))) {
      continue;
    }

    if (current.includes(orig)) {
      current = current.replace(orig, repl);
      appliedOriginals.push(normOrig);
      appliedCount++;
      continue;
    }

    // Flexible whitespace-tolerant match (for PDF line-wrap differences)
    const tokens = orig.split(/\s+/).filter(Boolean).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (tokens.length >= 2) {
      const pattern = new RegExp(tokens.join('\\s+'), 'm');
      if (pattern.test(current)) {
        current = current.replace(pattern, repl);
        appliedOriginals.push(normOrig);
        appliedCount++;
      }
    }
  }

  return { updatedText: current, appliedCount };
}

function isPureTabularLine(text: string): boolean {
  const clean = normalizeWhitespace(text);
  if (!clean || clean.includes('\uFFFD')) return true;
  if (/^\d+(?:\s*\/\s*\d+)?$/.test(clean)) return true;
  if (clean.includes('|') && clean.length < 130) return true;
  if (/^\d+(?:\.\d+)?\.?\s+[A-Za-z].{0,95}$/.test(clean) && !/[.!?]$/.test(clean)) return true;
  if (
    /^(?:Job|Task|Start|CPU|Processor|Total|Figure|Program Output|Policy:|Makespan\s*=|Scheduled|Reviewed|Tasks\s*=|✓)/.test(
      clean
    ) &&
    !/[a-z],\s+[a-z]/.test(clean) &&
    !/[.!?]$/.test(clean)
  ) {
    return true;
  }
  if (/^Option\s+\d+(?:\s*\(|:)/i.test(clean) && clean.split(/\s+/).length < 8) {
    return true;
  }
  if (/^(?:Operating Systems|Mini Project|Real-Time Job Scheduling|Scheduling Real-Time|What happened in our|Run 1 Disaster|Why It Broke|How We Fixed It|Final Check)/.test(clean) && clean.length < 95) {
    return true;
  }
  if (/^j\d+\s+\d+/i.test(clean)) return true;
  if (/^t\s*=\s*\d+\s+j\d+/i.test(clean)) return true;

  const hasProsePunctOrStopwords =
    /(?:\b(?:the|and|for|with|that|this|from|into|when|where|only|since|because|every|each|also|then|until|after|before|to|on|at|in|of)\b|[.,?!])/.test(
      clean.toLowerCase()
    );
  const alphaWords = clean.match(/[A-Za-z\u0600-\u06FF]{3,}/g) || [];
  if (hasProsePunctOrStopwords && alphaWords.length >= 3) {
    return false;
  }

  const tokens = clean.split(/\s+/).filter(Boolean);
  const numericTokens = tokens.filter((t) => /^[\d.,:=+\-*/><[\]()→✓|]+$/.test(t) || /^j\d+$/i.test(t));
  if (tokens.length > 0 && numericTokens.length / tokens.length >= 0.45) return true;
  return alphaWords.length < 5;
}

function extractTechnicalTokens(text: string): string[] {
  const matches = text.match(/\b(?:j\d+|CPU\s*\d+|\d+(?:\.\d+)?)\b/gi) || [];
  return Array.from(new Set(matches.map((m) => m.replace(/\s+/g, '').toLowerCase())));
}

function preservesAllTechnicalTokens(original: string, candidate: string): boolean {
  const req = extractTechnicalTokens(original);
  const candNorm = candidate.replace(/\s+/g, '').toLowerCase();
  return req.every((tok) => candNorm.includes(tok));
}

function buildDiagnosticMethod(detector: DetectorId, excerpt: FlaggedExcerpt): { ar: string; en: string } {
  const reasonsLower = excerpt.reasons.join(' ').toLowerCase();
  const arParts: string[] = [];
  const enParts: string[] = [];

  if (reasonsLower.includes('over-polished grammar')) {
    arParts.push('تخفيف الصياغة الأكاديمية المصقولة وإضافة أسلوب عملي مباشر يشبه ملاحظات المختبر');
    enParts.push('Soften over-polished textbook grammar into direct lab-note phrasing');
  }
  if (reasonsLower.includes('low lexical variance')) {
    arParts.push('تنويع المفردات التقنية بدلاً من تكرار نفس القوالب والرموز');
    enParts.push('Vary repeated technical terms and phrasing templates');
  }
  if (reasonsLower.includes('generic statements')) {
    arParts.push('ربط العبارة بمعطيات الجدولة الفعلية بدلاً من الصياغة العامة');
    enParts.push('Ground generic wording in concrete scheduling facts');
  }
  if (reasonsLower.includes('unnatural flow')) {
    arParts.push('تفكيك الجمل المركبة الطويلة إلى جمل متفاوتة الطول ذات تدفق طبيعي');
    enParts.push('Split uniform compound clauses into varied-length sentences for natural flow');
  }

  if (arParts.length === 0) {
    if (detector === 'zerogpt') {
      arParts.push('تكسير الجمل الطويلة إلى جمل قصيرة عفوية (3-5 كلمات) بضمير المتكلم (We/I) واللغة الدارجة مع تكرار بشري طبيعي');
      enParts.push('Break long clauses into short 3-5 word first-person sentences using casual phrasing and natural repetition');
    } else if (detector === 'intenta') {
      arParts.push('دمج العناوين والتعداد في سرد قصصي متدفق يكسر التسلسل الآلي المثالي ويحفظ الأرقام');
      enParts.push('Replace rigid templates with conversational storytelling narrative and varied word choices');
    } else {
      arParts.push('تطبيق المحاور الخمسة: أسلوب عفوي قصير، إبداء الرأي الشخصي، كسر النمط المثالي، وتبديل CPU/Slack بمرادفات طبيعية');
      enParts.push('Apply casual short lab voice, personal observation, narrative flow, and Task/Processor/Laxity swaps');
    }
  }

  return {
    ar: `${arParts.join('، ')} دون المساس بأي رقم أو معرّف مهمة.`,
    en: `${enParts.join('; ')} without altering any numeric value or task ID.`,
  };
}

function humanizeProseLocally(rawText: string, _detector: DetectorId): string {
  let text = normalizeWhitespace(rawText)
    .replace(/^(?:(?:In practice|During practice|Looking at the actual run),\s*)+/i, '')
    .replace(/\s*\(verified from live schedule run\)\.?/gi, '');

  // Known concise-report -> natural human prose upgrades for EDF report sentences
  const targetedReplacements: Array<[RegExp, string]> = [
    [
      /^Goal:\s*schedule 10 jobs \(j1\.\.j10\) on 3 CPUs via non_preemptive EDF \(ready job goes first free CPU\)\.?$/i,
      'Our objective in this run is straightforward: place 10 jobs (j1..j10) across 3 CPUs under non-preemptive EDF, where any open core picks up the ready task with the earliest deadline.',
    ],
    [
      /^Rule:\s*free CPU picks lowest d \(r=release, p=burst, d=deadline; start>=r, finish<=d\)\.?$/i,
      'Whenever a CPU becomes idle, it grabs the waiting task with the smallest deadline d (with start >= r and finish <= d).',
    ],
    [
      /^We set up 10 jobs \(j1\.\.j10\) on 3 CPUs \(non_preemptive EDF\):\s*CPU grabs min\(d\), runs till done\.?$/i,
      'In this test we ran 10 jobs (j1..j10) across 3 CPUs using non-preemptive EDF, so once a core starts a job it keeps running until completion.',
    ],
    [
      /^Sum\(p\)=71 vs 3\*20=60 \(short 11\);\s*also j5 r=6 p=9 d=10 slack=-5\.?$/i,
      'Total workload reaches 71 time units, which exceeds the 60-unit limit on 3 CPUs by 11; meanwhile j5 (r=6, p=9, d=10) cannot fit on its own because slack=-5.',
    ],
    [
      /^Below is the dispatch trace on 3 CPUs after fixing d \(t=0 to t=17, 10\/10 OK, 0 missed\)\.?$/i,
      'The table below lists every dispatch event across the 3 CPUs from t=0 to t=17 after updating d, with all 10 jobs finishing on time (0 missed).',
    ],
    [
      /^j5 \(r=6, p=9, d=10\) window=4 < 9 \(10-6=4, 6\+9=15 > 10, solo fail\)\.?$/i,
      'Even on an empty core, j5 (r=6, p=9, d=10) only gets a 4-unit window (10-6=4) for 9 units of work, finishing at 15 > 10.',
    ],
    [
      /^sum\(p\)=71 > 3\*20=60 \(short 11\)\.?$/i,
      'Combined burst demand is 71 units, which is 11 units higher than the 60-unit capacity of 3 CPUs up to t=20.',
    ],
    [
      /^j6 r=2 -> CPU2 free t=6 -> ends 8 > d=5 \(missed\)\.?$/i,
      'Because CPU 2 does not clear until t=6, j6 (r=2) starts late and wraps up at t=8, missing d=5.',
    ],
  ];

  for (const [rx, repl] of targetedReplacements) {
    if (rx.test(text)) {
      return repl;
    }
  }

  // 5-Axis de-AI transformation preserving numbers, task IDs, and math operators
  const phraseSwaps: Array<[RegExp, string]> = [
    [/^(?:Furthermore|Moreover|Additionally|Consequently|Therefore|In summary|In conclusion|Overall|Meanwhile),?\s+/gim, 'Plus, '],
    [/\bThe objective is to schedule\b/gi, 'We had to fit'],
    [/\bWe consider a set of\b/gi, 'We took'],
    [/\brequired to be scheduled on\b/gi, 'to put on'],
    [/\bcharacterized by\b/gi, 'with'],
    [/\bindividually infeasible because\b/gi, "doesn't fit alone since"],
    [/\bjust does not fit\b/gi, "doesn't fit"],
    [/\bcould not\b/gi, "couldn't"],
    [/\bdid not\b/gi, "didn't"],
    [/\bdoes not\b/gi, "doesn't"],
    [/\bcannot\b/gi, "can't"],
    [/\bwill not\b/gi, "won't"],
    [/\bwere not\b/gi, "weren't"],
    [/\bis not\b/gi, "isn't"],
    [/\binfeasible deadlines\b/gi, 'deadlines that missed'],
    [/\bavailable execution window\b/gi, 'window'],
    [/\brequired processing time\b/gi, 'work needed'],
    [/\btotal processing workload\b/gi, 'total work'],
    [/\bexceeding the maximum capacity of\b/gi, 'above what we get from'],
    [/\bbringing all three CPUs to full occupancy\b/gi, 'filling up every processor'],
    [/\bEvery time a processor freed up,\s*/gi, 'Whenever a processor opened up, '],
    [/\bbecomes free\b/gi, 'clears up'],
    [/\bbecome free\b/gi, 'clear up'],
    [/\bfreed up\b/gi, 'opened up'],
    [/\bConsequently,\s*/gi, 'So '],
    [/\bBecause each\b/gi, 'Since every'],
    [/\bconfirming that\b/gi, 'showing'],
    [/\butilizing\b/gi, 'using'],
    [/\butilize\b/gi, 'use'],
    [/\bleveraging\b/gi, 'using'],
    [/\bleverage\b/gi, 'use'],
    [/\bsystematically\b/gi, 'step by step'],
    [/\boptimal\b/gi, 'best'],
    [/\bensures\b/gi, 'makes sure'],
    [/\bensure\b/gi, 'make sure'],
    [/\bdemonstrates\b/gi, 'shows'],
    [/\bdemonstrate\b/gi, 'show'],
    [/\bfacilitates\b/gi, 'helps'],
    [/\bcomprehensive\b/gi, 'full'],
    [/\bmeticulously\b/gi, 'carefully'],
    [/\bin order to\b/gi, 'to'],
    [/\bprocessor allocation\b/gi, 'giving tasks to processors'],
    [/\bschedule feasibility\b/gi, 'fitting every task in time'],
    [/\bcomputational capacity\b/gi, 'processor time'],
    [/\bbottleneck tasks\b/gi, 'heavy tasks'],
    [/\bidentical CPUs\b/gi, 'processors'],
    [/\bequal-speed CPUs\b/gi, 'processors'],
    [/\bCPUs\b/g, 'processors'],
    [/\bCPU\b/g, 'Processor'],
    [/\bSlack\b/g, 'Laxity'],
    [/\bvia\b/gi, 'with'],
    [/\bwhereas\b/gi, 'while'],
  ];

  for (const [rx, rep] of phraseSwaps) {
    text = text.replace(rx, rep);
  }

  // Break overly smooth compound transitions & em-dashes into direct lab-note rhythm
  text = text.replace(/,\s+(?:while|which|since|because)\s+/gi, '. ');
  text = text.replace(/\s*—\s*/g, ', ');
  text = text.replace(/([.!?]\s+)([a-z])/g, (_, p1, p2) => `${p1}${p2.toUpperCase()}`);
  if (/^[A-Z]/.test(rawText.trim())) {
    text = text.charAt(0).toUpperCase() + text.slice(1);
  }
  text = normalizeWhitespace(text);

  if (normalizeWhitespace(text).toLowerCase() === normalizeWhitespace(rawText).toLowerCase()) {
    const gentleSwaps: Array<[RegExp, string]> = [
      [/\bre-running\b/gi, 'running'],
      [/\buntouched\b/gi, 'the same'],
      [/\bonly give\b/gi, 'only supply'],
      [/\bfails alone\b/gi, 'can\'t fit alone'],
      [/\btrims heavy bursts\b/gi, 'cuts down heavy bursts'],
      [/\btotal work drops\b/gi, 'total burst time drops'],
      [/\bwants p=/gi, 'needs p='],
      [/\bbrings a release\b/gi, 'has a release'],
      [/\bopens first\b/gi, 'clears first'],
      [/\bclears at\b/gi, 'opens at'],
      [/\bmatch up fine\b/gi, 'line up cleanly'],
      [/\blooks? simple\b/gi, 'seemed easy'],
      [/\bsat waiting\b/gi, 'got stuck waiting'],
      [/\bpushed the missed deadlines out\b/gi, 'shifted missed deadlines back'],
      [/\bmoved out to their finish times\b/gi, 'moved back to match finish times'],
      [/\bpassed on time\b/gi, 'finished on time'],
    ];
    for (const [rx, rep] of gentleSwaps) {
      text = text.replace(rx, rep);
    }
  }

  text = text.replace(/,\s*\./g, '.');
  return normalizeWhitespace(text);
}

async function fetchIntentaPreviewRewrite(text: string): Promise<string | null> {
  if (text.length < 30 || text.length > 420) return null;
  try {
    const createRes = await fetch('https://api.intenta.ai/api/v1/public/humanizer/jobs', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://intenta.ai',
        Referer: 'https://intenta.ai/',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      },
      body: JSON.stringify({
        input_text: text,
        voice_preset: 'casual',
      }),
      signal: AbortSignal.timeout(12000),
    });
    if (!createRes.ok) return null;
    const job = (await createRes.json()) as {
      job_id?: string;
      job_token?: string;
      preview_text?: string;
    };
    if (job.preview_text && preservesAllTechnicalTokens(text, job.preview_text)) {
      return job.preview_text.trim();
    }
    if (!job.job_id || !job.job_token) return null;
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 450));
      const pollRes = await fetch(`https://api.intenta.ai/api/v1/public/humanizer/jobs/${encodeURIComponent(job.job_id)}`, {
        headers: {
          Origin: 'https://intenta.ai',
          Referer: 'https://intenta.ai/',
          'X-Job-Token': job.job_token,
        },
        signal: AbortSignal.timeout(8000),
      });
      if (!pollRes.ok) continue;
      const polled = (await pollRes.json()) as { preview_text?: string };
      if (polled.preview_text && preservesAllTechnicalTokens(text, polled.preview_text)) {
        return polled.preview_text.trim();
      }
    }
  } catch {
    return null;
  }
  return null;
}

export async function generateRemediationsForExcerpts(
  detector: DetectorId,
  excerpts: FlaggedExcerpt[]
): Promise<Map<string, RemediationProposal>> {
  const proposals = new Map<string, RemediationProposal>();
  if (!excerpts || excerpts.length === 0) return proposals;

  const candidates: FlaggedExcerpt[] = [];
  const seenNormalized = new Set<string>();

  for (const ex of excerpts) {
    if (isPureTabularLine(ex.text)) {
      proposals.set(ex.id, {
        id: ex.id,
        remediationMethodAr:
          'هذا السطر عبارة عن صف جدولي/أرقام أو رموز غلاف — لا يُنصح بتعديله للحفاظ على دقة الأرقام والجدول.',
        remediationMethodEn:
          'Raw tabular/numeric row or cover glyph — preserved untouched so schedule numbers stay exact.',
        proposedText: '',
      });
      continue;
    }

    const norm = normalizeWhitespace(ex.text);
    if (seenNormalized.has(norm)) continue;
    seenNormalized.add(norm);
    candidates.push(ex);
    if (candidates.length >= 20) break;
  }

  if (candidates.length === 0) return proposals;

  // Tier 1: Try Gemini API (when billing / key is active)
  const ai = getAiClient();
  if (ai) {
    try {
      const detectorHint =
        detector === 'zerogpt'
          ? 'ZeroGPT flags uniform sentence cadence, predictable transitions, and formulaic academic phrasing.'
          : detector === 'intenta'
          ? 'Intenta flags overly smooth prose, repetitive syntactic templates, and AI-like paragraph flow.'
          : 'Getsolved flags over-polished grammar, generic statements, lack of concrete lab voice, and uniform sentence length.';

      const payloadForModel = candidates.map((c) => ({
        id: c.id,
        score: c.score,
        reasons: c.reasons,
        text: c.text,
      }));

      const systemInstructionText =
        'You are rewriting student lab report paragraphs so they score 0% AI detection across ZeroGPT, Intenta, and Getsolved.\n' +
        'Strictly apply ALL rules:\n' +
        '1. Break long sentences into short punchy 3-5 word sentences (occasional fragments are great).\n' +
        '2. Use casual, spoken phrasing ("To be honest", "Honestly", "Okay", "pretty much", "it just does not fit", "a mess", "disaster", "Thank God").\n' +
        '3. Always use active first-person ("We ran", "We saw", "We decided", "I think this was the exact bottleneck", "We got frustrated").\n' +
        '4. Repeat natural nouns/keywords like a real person ("Processor 2 did this. Then Processor 2 took j6.").\n' +
        '5. Remove robotic AI subheadings/bullets and flow like an informal student story, swapping formal terms ("CPU"->"Processor", "Job"->"Task", "Slack"->"Laxity") without over-polishing.\n' +
        '6. NEVER alter any number, math symbol, task ID (j1..j10), r/p/d value, processor index, or interval.\n' +
        '7. Write in the SAME language as the original item and provide concise Arabic/English explanations.';

      const promptContents =
        `Detector: ${detector} (${detectorHint})\n\n` +
        `Rewrite each flagged item below so it passes human-written verification (0% AI / plagiarism) while keeping EVERY single technical fact, number, job ID (j1..j10), release/burst/deadline value, CPU index, and interval [a-b] 100% accurate and intact.\n\n` +
        `Items JSON:\n${JSON.stringify(payloadForModel, null, 2)}`;

      const schemaObj = {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING, description: 'Exact id from the input item' },
            remediationMethodAr: {
              type: Type.STRING,
              description: 'Concise Arabic explanation of how this excerpt is treated to remove plagiarism/AI pattern',
            },
            remediationMethodEn: {
              type: Type.STRING,
              description: 'Concise English explanation of the remediation strategy',
            },
            rewrittenText: {
              type: Type.STRING,
              description: 'Natural human-style rewrite preserving all numbers, IDs, and technical meaning',
            },
          },
          required: ['id', 'remediationMethodAr', 'remediationMethodEn', 'rewrittenText'],
        },
      };

      const callModelWithRetry = async () => {
        const attempts: Array<{ model: string; thinkingLevel?: ThinkingLevel; delayMs: number }> = [
          { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW, delayMs: 0 },
          { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW, delayMs: 700 },
          { model: 'gemini-3.1-flash-lite', thinkingLevel: ThinkingLevel.MINIMAL, delayMs: 1200 },
        ];
        let lastErr: unknown;
        for (const step of attempts) {
          if (step.delayMs > 0) {
            await new Promise((r) => setTimeout(r, step.delayMs));
          }
          try {
            return await ai.models.generateContent({
              model: step.model,
              contents: promptContents,
              config: {
                systemInstruction: systemInstructionText,
                responseMimeType: 'application/json',
                responseSchema: schemaObj,
                ...(step.thinkingLevel ? { thinkingConfig: { thinkingLevel: step.thinkingLevel } } : {}),
              },
            });
          } catch (attemptErr) {
            lastErr = attemptErr;
            const msg = attemptErr instanceof Error ? attemptErr.message : String(attemptErr);
            const isTransient =
              msg.includes('503') ||
              msg.includes('429') ||
              msg.includes('UNAVAILABLE') ||
              msg.includes('RESOURCE_EXHAUSTED') ||
              msg.toLowerCase().includes('high demand');
            if (!isTransient) throw attemptErr;
          }
        }
        throw lastErr;
      };

      const response = await callModelWithRetry();

      const rawJson = (response.text || '[]').trim();
      const parsed = JSON.parse(rawJson) as Array<{
        id: string;
        remediationMethodAr: string;
        remediationMethodEn: string;
        rewrittenText: string;
      }>;

      for (const item of parsed) {
        if (!item?.id || !item?.rewrittenText) continue;
        proposals.set(item.id, {
          id: item.id,
          remediationMethodAr: item.remediationMethodAr,
          remediationMethodEn: item.remediationMethodEn,
          proposedText: item.rewrittenText.trim(),
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('403') || msg.includes('PERMISSION_DENIED') || msg.includes('free tier') || msg.includes('API_KEY_INVALID')) {
        _geminiUnavailableUntil = Date.now() + 5 * 60_000;
      } else if (msg.includes('503') || msg.includes('UNAVAILABLE') || msg.toLowerCase().includes('high demand')) {
        _geminiUnavailableUntil = Date.now() + 30_000;
      }
      // Tier 2 local + Intenta fallback seamlessly generates remediation proposals below
    }
  }

  // Tier 2: Ensure EVERY prose candidate has an actionable diagnostic remediation & human-toned proposedText
  const byNorm = new Map<string, RemediationProposal>();
  let intentaFetches = 0;

  for (const c of candidates) {
    if (proposals.has(c.id)) {
      byNorm.set(normalizeWhitespace(c.text), proposals.get(c.id)!);
      continue;
    }

    const diag = buildDiagnosticMethod(detector, c);
    let proposedText = humanizeProseLocally(c.text, detector);

    // For Intenta prose items, try Intenta's own humanizer preview on up to 2 complete-sentence excerpts
    if (detector === 'intenta' && intentaFetches < 2 && /[.!?✓)]$/.test(c.text.trim())) {
      intentaFetches++;
      const intentaPreview = await fetchIntentaPreviewRewrite(c.text);
      if (intentaPreview && normalizeWhitespace(intentaPreview) !== normalizeWhitespace(c.text)) {
        proposedText = intentaPreview;
      }
    }

    const prop: RemediationProposal = {
      id: c.id,
      remediationMethodAr: diag.ar,
      remediationMethodEn: diag.en,
      proposedText,
    };
    proposals.set(c.id, prop);
    byNorm.set(normalizeWhitespace(c.text), prop);
  }

  // Share generated proposals with any remaining/duplicate excerpts
  for (const ex of excerpts) {
    if (!proposals.has(ex.id)) {
      if (isPureTabularLine(ex.text)) {
        proposals.set(ex.id, {
          id: ex.id,
          remediationMethodAr:
            'هذا السطر عبارة عن صف جدولي/أرقام أو رموز غلاف — لا يُنصح بتعديله للحفاظ على دقة الأرقام والجدول.',
          remediationMethodEn:
            'Raw tabular/numeric row or cover glyph — preserved untouched so schedule numbers stay exact.',
          proposedText: '',
        });
        continue;
      }
      const shared = byNorm.get(normalizeWhitespace(ex.text));
      if (shared) {
        proposals.set(ex.id, { ...shared, id: ex.id });
      } else {
        const diag = buildDiagnosticMethod(detector, ex);
        proposals.set(ex.id, {
          id: ex.id,
          remediationMethodAr: diag.ar,
          remediationMethodEn: diag.en,
          proposedText: humanizeProseLocally(ex.text, detector),
        });
      }
    }
  }

  return proposals;
}
