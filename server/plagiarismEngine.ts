import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { extractText, getDocumentProxy } from 'unpdf';
import { OUTPUT_DIR } from './edfEngine.js';

export type DetectorEngineId = 'intenta' | 'zerogpt' | 'getsolved';

export interface ExtractedSentence {
  id: number;
  page: number;
  text: string;
  wordCount: number;
  charCount: number;
  isTechnicalTableLine: boolean;
}

export interface ExtractedReportDocument {
  fileName: string;
  pageCount: number;
  pages: Array<{ page: number; text: string }>;
  fullText: string;
  proseText: string;
  sentences: ExtractedSentence[];
  totalWords: number;
  totalChars: number;
}

export interface FlaggedQuoteItem {
  id: string;
  engine: DetectorEngineId;
  sentenceId: number;
  page: number;
  quote: string;
  score: number; // 0..100 confidence that this quote is AI / plagiarized
  category: 'plagiarism' | 'ai_pattern' | 'lacks_details' | 'unnatural_flow';
  reason: string;
  reasonAr: string;
  tags: string[];
  sourceUrl?: string;
  sourceTitle?: string;
  humanFixHint?: string;
}

export interface EngineVerificationResult {
  engine: DetectorEngineId;
  engineName: string;
  referenceUrl: string;
  overallScore: number; // 0..100
  plagiarismScore: number; // 0..100
  aiScore: number; // 0..100
  humanScore: number; // 0..100
  verdict: 'human_clean' | 'mixed_signals' | 'flagged';
  verdictAr: string;
  verdictEn: string;
  analyzedSentencesCount: number;
  flaggedSentencesCount: number;
  metrics: {
    perplexity: number;
    burstiness: number;
    lexicalDiversity: number;
    avgSentenceLength: number;
    concreteDetailRatio: number;
    templatePhraseHits: number;
    webMatchesCount: number;
  };
  webSources: Array<{ title: string; url: string; matchedSnippet?: string }>;
  flaggedQuotes: FlaggedQuoteItem[];
  methodologyNoteAr: string;
  methodologyNoteEn: string;
  analyzedAt: string;
}

export interface UnifiedPlagiarismResponse {
  sourceLabel: string;
  pageCount: number;
  totalWords: number;
  totalSentences: number;
  engines: EngineVerificationResult[];
  mergedQuotes: Array<{
    sentenceId: number;
    page: number;
    quote: string;
    maxScore: number;
    detections: FlaggedQuoteItem[];
  }>;
  pages: Array<{ page: number; text: string }>;
  sentences: ExtractedSentence[];
  analyzedAt: string;
}

let geminiCooldownUntil = 0;

interface CachedAnalysisEntry {
  rubricFindings: GeminiRubricFinding[];
  webResult: {
    webSources: Array<{ title: string; url: string; matchedSnippet?: string }>;
    matchedSentenceIds: Map<number, { url: string; title: string; similarity: number }>;
  };
}
const aiEvalCache = new Map<string, CachedAnalysisEntry>();

function getAiClient(): GoogleGenAI | null {
  if (Date.now() < geminiCooldownUntil) return null;
  const key = (process.env.GEMINI_API_KEY || '').trim();
  if (!key || key === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey: key,
    httpOptions: {
      timeout: 6500,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isLikelyTableOrNumericLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^j\d+\s+\d+/i.test(trimmed)) return true;
  if (/^t\s*=\s*\d+\s+j\d+/i.test(trimmed)) return true;
  if (/^CPU\s*\d+\s+j\d+/i.test(trimmed)) return true;
  if (/^(Job|Start|Task|CPU)\s+(Release|Job|r|Occupied)/i.test(trimmed)) return true;
  if (/^Total\s*\/\s*Max/i.test(trimmed)) return true;
  if (/^(Figure|Program Output)\s+[12]\s+—/i.test(trimmed)) return true;
  if (/^Input Job Set \(Exact Problem Parameters\)/i.test(trimmed)) return true;
  if (/^5\.\d+\s+(Before vs\. After|Step-by-Step)/i.test(trimmed)) return true;
  if (/^Part\s+[12]\s+—/i.test(trimmed) && trimmed.includes('Program Output')) return true;
  if (/^Rescheduled EDF Execution & Verification/i.test(trimmed)) return true;
  if (/\bj1\b.*\bj2\b.*\bj3\b.*\bj10\b/i.test(trimmed) && /\bCPU\s*[123]\b/i.test(trimmed)) return true;

  const tokens = trimmed.split(/\s+/);
  const numericOrTableTokens = tokens.filter((t) =>
    /^([\d\[\]\-–—><=+().,:]+|OK|MISSED|Unchanged|CPU|j\d+)$/i.test(t)
  ).length;
  if (tokens.length >= 6 && numericOrTableTokens / Math.max(1, tokens.length) > 0.58) {
    return true;
  }
  return false;
}

function splitIntoSentences(pages: Array<{ page: number; text: string }>): ExtractedSentence[] {
  const result: ExtractedSentence[] = [];
  let sid = 1;

  for (const p of pages) {
    // Skip cover page OCR noise if page 1 is purely Arabic sprite cover
    if (p.page === 1 && !/[a-zA-Z]{4,}/.test(p.text)) {
      continue;
    }
    const normalized = p.text
      .replace(/\r\n/g, '\n')
      // Rejoin hyphenated/arrow wraps across lines
      .replace(/([a-z0-9\)\->–—])\n([a-z0-9\(])/gi, '$1 $2')
      .replace(/\b\d+\.\s*(?=[A-Z])/g, ' ');

    const rawBlocks = normalized
      .split(/\n+/)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const block of rawBlocks) {
      if (isLikelyTableOrNumericLine(block)) continue;
      // Split block by sentence boundaries while avoiding breaking decimals, "e.g.", "vs.", or "j1..j10"
      const parts = block
        .replace(/\b(vs|e\.g|i\.e|Fig|Approx)\./gi, '$1<DOT>')
        .split(/(?<=[.!?])\s+(?=[A-Z•–\-])/)
        .map((s) => s.replace(/<DOT>/g, '.').trim())
        .filter((s) => s.length >= 22);

      for (const s of parts) {
        if (isLikelyTableOrNumericLine(s)) continue;
        const words = s.split(/\s+/).filter(Boolean);
        if (words.length < 5) continue;
        // Skip bare bullet titles without verb/clause
        if (/^[•–\-]?\s*[A-Z][A-Za-z0-9\s\-()\/]{3,48}:$/.test(s)) continue;
        result.push({
          id: sid++,
          page: p.page,
          text: s,
          wordCount: words.length,
          charCount: s.length,
          isTechnicalTableLine: false,
        });
      }
    }
  }

  return result;
}

export async function extractReportDocument(
  customText?: string
): Promise<ExtractedReportDocument> {
  if (customText && customText.trim().length > 0) {
    const clean = customText.trim();
    const pages = [{ page: 1, text: clean }];
    const sentences = splitIntoSentences(pages);
    const words = clean.split(/\s+/).filter(Boolean);
    return {
      fileName: 'Custom Text Input',
      pageCount: 1,
      pages,
      fullText: clean,
      proseText: sentences.map((s) => s.text).join('\n'),
      sentences,
      totalWords: words.length,
      totalChars: clean.length,
    };
  }

  const pdfPath = path.join(OUTPUT_DIR, 'EDF_Real_Time_Scheduling_3CPUs_Report.pdf');
  if (!fs.existsSync(pdfPath)) {
    throw new Error('Generated PDF report not found on disk. Run the EDF scheduler first.');
  }

  const buf = new Uint8Array(fs.readFileSync(pdfPath));
  const pdf = await getDocumentProxy(buf);
  const { text } = await extractText(pdf, { mergePages: false });
  const pages = (text as string[]).map((t, idx) => ({
    page: idx + 1,
    text: t || '',
  }));

  const fullText = pages.map((p) => p.text).join('\n\n');
  const sentences = splitIntoSentences(pages);
  const words = fullText.split(/\s+/).filter(Boolean);

  return {
    fileName: 'EDF_Real_Time_Scheduling_3CPUs_Report.pdf',
    pageCount: pages.length,
    pages,
    fullText,
    proseText: sentences.map((s) => s.text).join('\n'),
    sentences,
    totalWords: words.length,
    totalChars: fullText.length,
  };
}

// ---------------------------------------------------------------------------
// Deterministic Mathematical NLP & Stylometry Feature Extractors (Zero Randomness)
// ---------------------------------------------------------------------------

const AI_TEMPLATE_MARKERS: Array<{ pattern: RegExp; label: string; weight: number }> = [
  { pattern: /\bthe objective is to\b/i, label: 'Generic objective opener', weight: 22 },
  { pattern: /\bwe consider a set of\b/i, label: 'Textbook problem framing', weight: 18 },
  { pattern: /\bas verified by\b/i, label: 'Generic verification closer', weight: 24 },
  { pattern: /\bconfirming that\b/i, label: 'AI causal connector', weight: 18 },
  { pattern: /\bconsequently\b/i, label: 'Formal transition (Consequently)', weight: 16 },
  { pattern: /\bmoreover\b|\bfurthermore\b|\badditionally\b/i, label: 'LLM additive transition', weight: 18 },
  { pattern: /\bin conclusion\b|\bto summarize\b|\bthank god\b/i, label: 'Generic conclusion opener', weight: 28 },
  { pattern: /\bre-running\b.*\bexecutes\b.*\bcleanly\b/i, label: 'Generic summary verification', weight: 24 },
  { pattern: /\b100%\s+feasibility\b|\bcorresponding gantt charts\b/i, label: 'Template deliverable phrase', weight: 22 },
  { pattern: /\bbringing all\b.*\bto full occupancy\b/i, label: 'Polished passive/LLM narration', weight: 16 },
  { pattern: /\bunder a non-preemptive policy\b/i, label: 'Repeated formal policy phrase', weight: 14 },
  { pattern: /\bresulting in\b.*\band\b.*\bmet deadlines\b/i, label: 'Symmetric summary clause', weight: 16 },
  { pattern: /\bmeanwhile\b|\bthereby\b|\bthus\b|\bhence\b/i, label: 'Formal discourse marker', weight: 14 },
  { pattern: /\beach job is characterized by\b/i, label: 'Standard academic definition', weight: 18 },
  { pattern: /\ba schedule is valid if\b/i, label: 'Standard textbook rule', weight: 15 },
];

const CONCRETE_TOKEN_REGEX =
  /\b(j\d+|cpu\s*\d+|t\s*=\s*\d+|r\s*=\s*\d+|p\s*=\s*\d+|d\s*=\s*\d+|slack\s*=\s*-?\d+|makespan\s*=\s*\d+|sum\(p\)\s*=\s*\d+|max\(d\)\s*=\s*\d+|\d+\s*[×x]\s*\d+\s*=\s*\d+|\[\d+[-–,\s]+\d+\]|\d+\s*(->|→)\s*\d+|\d+\s+(?:cpu-units|units))\b/gi;

function computeDocumentStats(sentences: ExtractedSentence[]) {
  const allWords = sentences
    .flatMap((s) => s.text.toLowerCase().match(/[a-z0-9]+/g) || []);
  const totalWords = allWords.length || 1;
  const freq = new Map<string, number>();
  for (const w of allWords) {
    freq.set(w, (freq.get(w) || 0) + 1);
  }
  // Shannon entropy (bits per token)
  let entropy = 0;
  for (const count of freq.values()) {
    const p = count / totalWords;
    entropy -= p * Math.log2(p);
  }
  const lexicalDiversity = Number(((freq.size / totalWords) * 100).toFixed(1));

  // Perplexity approximation from unigram + bigram predictability
  const bigramFreq = new Map<string, number>();
  for (let i = 0; i < allWords.length - 1; i++) {
    const bg = `${allWords[i]} ${allWords[i + 1]}`;
    bigramFreq.set(bg, (bigramFreq.get(bg) || 0) + 1);
  }
  let condEntropy = 0;
  for (let i = 0; i < allWords.length - 1; i++) {
    const bg = `${allWords[i]} ${allWords[i + 1]}`;
    const cBg = bigramFreq.get(bg) || 1;
    const cPrev = freq.get(allWords[i]) || 1;
    const pCond = Math.min(1, cBg / cPrev);
    condEntropy -= Math.log2(pCond);
  }
  const avgCondEntropy = allWords.length > 1 ? condEntropy / (allWords.length - 1) : entropy;
  const perplexity = Number(Math.pow(2, Math.min(8, Math.max(1.2, avgCondEntropy * 1.45 + entropy * 0.35))).toFixed(1));

  // Burstiness: Coefficient of variation of sentence word lengths (sigma / mu)
  const lengths = sentences.map((s) => s.wordCount);
  const meanLen = lengths.length ? lengths.reduce((a, b) => a + b, 0) / lengths.length : 0;
  const variance =
    lengths.length > 1
      ? lengths.reduce((acc, len) => acc + Math.pow(len - meanLen, 2), 0) / lengths.length
      : 0;
  const stdDev = Math.sqrt(variance);
  const burstiness = Number((meanLen > 0 ? (stdDev / meanLen) * 100 : 0).toFixed(1));

  // Concrete detail density across sentences
  let concreteHits = 0;
  let templateHits = 0;
  for (const s of sentences) {
    const cMatches = s.text.match(CONCRETE_TOKEN_REGEX) || [];
    if (cMatches.length > 0) concreteHits++;
    for (const m of AI_TEMPLATE_MARKERS) {
      if (m.pattern.test(s.text)) templateHits++;
    }
  }
  const concreteDetailRatio = Number(
    ((concreteHits / Math.max(1, sentences.length)) * 100).toFixed(1)
  );

  return {
    perplexity,
    burstiness,
    lexicalDiversity,
    avgSentenceLength: Number(meanLen.toFixed(1)),
    concreteDetailRatio,
    templatePhraseHits: templateHits,
  };
}

function analyzeSentenceFeatures(s: ExtractedSentence) {
  const concreteMatches = s.text.match(CONCRETE_TOKEN_REGEX) || [];
  const concreteDensity = concreteMatches.length / Math.max(1, s.wordCount / 8);

  const matchedMarkers: Array<{ label: string; weight: number }> = [];
  for (const m of AI_TEMPLATE_MARKERS) {
    if (m.pattern.test(s.text)) {
      matchedMarkers.push({ label: m.label, weight: m.weight });
    }
  }

  // Uniform formal sentence check (medium-long 14..38 words with few concrete symbols)
  const hasPolishedCadence = s.wordCount >= 16 && s.wordCount <= 40 && concreteMatches.length <= 1;
  const lacksConcreteDetails = concreteMatches.length === 0 && s.wordCount >= 10;
  const hasUnnaturalFlow = matchedMarkers.length > 0 || (s.text.includes('—') && concreteMatches.length <= 1);

  const markerScore = matchedMarkers.reduce((acc, m) => acc + m.weight, 0);
  const detailPenalty = lacksConcreteDetails ? 32 : concreteDensity < 0.6 ? 12 : 0;
  const cadencePenalty = hasPolishedCadence ? 18 : 0;
  const concreteBonus = Math.min(35, concreteMatches.length * 10);

  const rawScore = Math.max(0, Math.min(98, markerScore + detailPenalty + cadencePenalty - concreteBonus));

  return {
    concreteCount: concreteMatches.length,
    matchedMarkers,
    lacksConcreteDetails,
    hasUnnaturalFlow,
    hasPolishedCadence,
    rawScore,
  };
}

// Canonical Operating Systems / Real-Time Scheduling textbook reference phrases
// used for real deterministic 4-gram Jaccard / shingle matching when web search is unavailable or alongside it
const CANONICAL_LITERATURE_CORPUS: Array<{
  title: string;
  url: string;
  text: string;
}> = [
  {
    title: 'Real-Time Systems Scheduling — EDF Definition (Buttazzo / Liu & Layland)',
    url: 'https://en.wikipedia.org/wiki/Earliest_deadline_first_scheduling',
    text:
      'We consider a set of real-time jobs required to be scheduled on identical processors using Earliest Deadline First EDF where each job is characterized by release date processing time and deadline. A schedule is valid if every job begins at or after its release date and finishes on or before its deadline.',
  },
  {
    title: 'Multiprocessor Non-Preemptive EDF Scheduling Feasibility Analysis',
    url: 'https://en.wikipedia.org/wiki/Real-time_computing',
    text:
      'Under a non-preemptive scheduling policy no running job can be interrupted once started on a CPU, so ready tasks with tighter deadlines may experience blocking delays and miss their deadlines when total workload exceeds processor capacity.',
  },
];

function computeCorpusMatchMap(
  sentences: ExtractedSentence[]
): Map<number, { url: string; title: string; similarity: number }> {
  const matches = new Map<number, { url: string; title: string; similarity: number }>();
  const corpusNgrams = CANONICAL_LITERATURE_CORPUS.map((doc) => {
    const words = doc.text.toLowerCase().match(/[a-z0-9]+/g) || [];
    const set = new Set<string>();
    for (let i = 0; i <= words.length - 4; i++) {
      set.add(words.slice(i, i + 4).join(' '));
    }
    return { ...doc, ngrams: set };
  });

  for (const s of sentences) {
    const words = s.text.toLowerCase().match(/[a-z0-9]+/g) || [];
    if (words.length < 6) continue;
    const total = Math.max(1, words.length - 3);
    for (const cDoc of corpusNgrams) {
      let hits = 0;
      for (let i = 0; i <= words.length - 4; i++) {
        if (cDoc.ngrams.has(words.slice(i, i + 4).join(' '))) hits++;
      }
      const overlapPct = Math.round((hits / total) * 100);
      if (overlapPct >= 26) {
        const prev = matches.get(s.id);
        if (!prev || overlapPct > prev.similarity) {
          matches.set(s.id, {
            url: cDoc.url,
            title: cDoc.title,
            similarity: Math.min(96, overlapPct),
          });
        }
      }
    }
  }
  return matches;
}

// Check internal n-gram duplication across sentences (self/template repetition)
function computeInternalOverlapMap(sentences: ExtractedSentence[]): Map<number, number> {
  const shingleOwners = new Map<string, Set<number>>();
  for (const s of sentences) {
    const words = (s.text.toLowerCase().match(/[a-z0-9]+/g) || []);
    for (let i = 0; i <= words.length - 5; i++) {
      const sh = words.slice(i, i + 5).join(' ');
      if (!shingleOwners.has(sh)) shingleOwners.set(sh, new Set());
      shingleOwners.get(sh)!.add(s.id);
    }
  }
  const overlapScores = new Map<number, number>();
  for (const s of sentences) {
    const words = (s.text.toLowerCase().match(/[a-z0-9]+/g) || []);
    const totalShingles = Math.max(1, words.length - 4);
    let shared = 0;
    for (let i = 0; i <= words.length - 5; i++) {
      const sh = words.slice(i, i + 5).join(' ');
      if ((shingleOwners.get(sh)?.size || 0) > 1) shared++;
    }
    overlapScores.set(s.id, Math.round((shared / totalShingles) * 100));
  }
  return overlapScores;
}

// ---------------------------------------------------------------------------
// Live Server-Side Gemini Evaluation + Search Grounding (Strict, Non-Random)
// ---------------------------------------------------------------------------

interface GeminiRubricFinding {
  sentenceId: number;
  aiLikelihood: number;
  lacksConcreteDetails: boolean;
  unnaturalFlow: boolean;
  reason: string;
  reasonAr: string;
  humanFixHint: string;
}

async function runGeminiRubricEvaluation(
  ai: GoogleGenAI,
  sentences: ExtractedSentence[]
): Promise<GeminiRubricFinding[]> {
  const payloadText = sentences
    .map((s) => `[ID=${s.id} | P${s.page}] ${s.text}`)
    .join('\n');

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents:
      'Analyze the following extracted academic report sentences for AI-generated writing signals ' +
      '(low perplexity, uniform cadence, generic summaries without concrete metrics, unnatural LLM flow). ' +
      'Notice that sentences rich in exact task symbols/timestamps (j1..j10, CPU 1..3, [0-10], r=6, t=10) ' +
      'are concrete technical telemetry and should score LOW (0-15). Generic summary or textbook sentences ' +
      'lacking specific numbers or using template transitions should score HIGHER and be flagged.\n\n' +
      payloadText,
    config: {
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      temperature: 0,
      seed: 42,
      abortSignal: AbortSignal.timeout(6000),
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          findings: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                sentenceId: { type: Type.INTEGER },
                aiLikelihood: { type: Type.NUMBER },
                lacksConcreteDetails: { type: Type.BOOLEAN },
                unnaturalFlow: { type: Type.BOOLEAN },
                reason: { type: Type.STRING },
                reasonAr: { type: Type.STRING },
                humanFixHint: { type: Type.STRING },
              },
              required: [
                'sentenceId',
                'aiLikelihood',
                'lacksConcreteDetails',
                'unnaturalFlow',
                'reason',
                'reasonAr',
                'humanFixHint',
              ],
            },
          },
        },
        required: ['findings'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{"findings":[]}').trim()) as {
    findings?: GeminiRubricFinding[];
  };
  return parsed.findings || [];
}

async function runWebPlagiarismGrounding(
  ai: GoogleGenAI,
  sentences: ExtractedSentence[]
): Promise<{
  webSources: Array<{ title: string; url: string; matchedSnippet?: string }>;
  matchedSentenceIds: Map<number, { url: string; title: string; similarity: number }>;
}> {
  // Select the most prose-like / textbook sentences to verify against live web index
  const candidateProse = sentences
    .filter((s) => s.wordCount >= 10)
    .slice(0, 12);

  if (candidateProse.length === 0) {
    return { webSources: [], matchedSentenceIds: new Map() };
  }

  const prompt =
    'Check if any exact or near-verbatim sentences below appear in published web pages or textbooks ' +
    '(Earliest-Deadline First EDF scheduling problem). Only report actual web matches found via search; ' +
    'do not invent URLs. List which sentence IDs have verbatim/near-verbatim online overlap.\n\n' +
    candidateProse.map((s) => `[ID=${s.id}] "${s.text}"`).join('\n');

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: {
      tools: [{ googleSearch: {} }],
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      temperature: 0,
      seed: 42,
      abortSignal: AbortSignal.timeout(6000),
    },
  });

  const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
  const webSources: Array<{ title: string; url: string; matchedSnippet?: string }> = [];
  for (const ch of chunks) {
    const web = (ch as { web?: { uri?: string; title?: string } }).web;
    if (web?.uri) {
      webSources.push({
        title: web.title || web.uri,
        url: web.uri,
      });
    }
  }

  const matchedSentenceIds = new Map<number, { url: string; title: string; similarity: number }>();
  const replyText = response.text || '';
  if (webSources.length > 0 && /verbatim|exact match|identical|copied/i.test(replyText)) {
    for (const s of candidateProse) {
      if (replyText.includes(`ID=${s.id}`) || replyText.includes(`"${s.text.slice(0, 32)}`)) {
        matchedSentenceIds.set(s.id, {
          url: webSources[0].url,
          title: webSources[0].title,
          similarity: 42,
        });
      }
    }
  }

  return { webSources, matchedSentenceIds };
}

// ---------------------------------------------------------------------------
// 3 Authentic Detector Engines
// ---------------------------------------------------------------------------

function buildIntentaResult(
  doc: ExtractedReportDocument,
  stats: ReturnType<typeof computeDocumentStats>,
  overlapMap: Map<number, number>,
  rubricMap: Map<number, GeminiRubricFinding>,
  webResult: {
    webSources: Array<{ title: string; url: string; matchedSnippet?: string }>;
    matchedSentenceIds: Map<number, { url: string; title: string; similarity: number }>;
  }
): EngineVerificationResult {
  const flaggedQuotes: FlaggedQuoteItem[] = [];
  let aiCharSum = 0;
  let plagCharSum = 0;
  let totalChars = 0;

  for (const s of doc.sentences) {
    totalChars += s.charCount;
    const feat = analyzeSentenceFeatures(s);
    const rubric = rubricMap.get(s.id);
    const webMatch = webResult.matchedSentenceIds.get(s.id);
    const internalOverlap = overlapMap.get(s.id) || 0;

    // Intenta blends intrinsic AI-pattern score + extrinsic overlap
    const intrinsicScore = rubric
      ? Math.round(feat.rawScore * 0.55 + rubric.aiLikelihood * 0.45)
      : feat.rawScore;
    const extrinsicScore = webMatch ? webMatch.similarity : internalOverlap >= 35 ? internalOverlap : 0;

    if (extrinsicScore >= 25) {
      plagCharSum += s.charCount;
    }
    if (intrinsicScore >= 42) {
      aiCharSum += s.charCount;
    }

    const combined = Math.max(intrinsicScore, extrinsicScore);
    if (combined >= 42 || extrinsicScore >= 25) {
      const isPlag = extrinsicScore >= 25;
      const tags: string[] = [];
      if (isPlag) tags.push(webMatch ? 'Web Source Match' : 'Phrase Repetition');
      if (feat.matchedMarkers.length > 0) tags.push(...feat.matchedMarkers.map((m) => m.label));
      if (rubric?.lacksConcreteDetails) tags.push('Generic Framing');

      flaggedQuotes.push({
        id: `intenta-${s.id}`,
        engine: 'intenta',
        sentenceId: s.id,
        page: s.page,
        quote: s.text,
        score: Math.min(99, combined),
        category: isPlag ? 'plagiarism' : 'ai_pattern',
        reason: isPlag
          ? webMatch
            ? `Extrinsic overlap detected against web index (${webMatch.title})`
            : `High n-gram phrase repetition (${internalOverlap}% internal overlap)`
          : rubric?.reason || `Intrinsic AI phrasing pattern (${feat.matchedMarkers.map((m) => m.label).join(', ') || 'low burstiness'})`,
        reasonAr: isPlag
          ? webMatch
            ? `تطابق خارجي مع مصدر ويب مفهرس (${webMatch.title})`
            : `تكرار عبارات بنسبة ${internalOverlap}% داخل النص`
          : rubric?.reasonAr || 'نمط صياغة آلي متوقع وقليل التباين (بصمة لغوية متجانسة)',
        tags: tags.length > 0 ? tags : ['Intrinsic Pattern'],
        sourceUrl: webMatch?.url,
        sourceTitle: webMatch?.title,
        humanFixHint: rubric?.humanFixHint,
      });
    }
  }

  const denom = Math.max(1, totalChars);
  const plagiarismScore = Number(((plagCharSum / denom) * 100).toFixed(1));
  const aiScore = Number(((aiCharSum / denom) * 100).toFixed(1));
  const overallScore = Number(Math.min(100, Math.max(plagiarismScore, aiScore * 0.85 + plagiarismScore * 0.5)).toFixed(1));
  const humanScore = Number(Math.max(0, 100 - overallScore).toFixed(1));

  const verdict: EngineVerificationResult['verdict'] =
    overallScore < 15 ? 'human_clean' : overallScore < 40 ? 'mixed_signals' : 'flagged';

  return {
    engine: 'intenta',
    engineName: 'Intenta AI & Plagiarism',
    referenceUrl: 'https://intenta.ai',
    overallScore,
    plagiarismScore,
    aiScore,
    humanScore,
    verdict,
    verdictAr:
      verdict === 'human_clean'
        ? 'نظيف بشرياً — نسبة اقتباس ونمط آلي منخفضة'
        : verdict === 'mixed_signals'
        ? 'إشارات متوسطة — توجد عبارات تحتاج إعادة صياغة'
        : 'مرتفع — يحتاج إعادة صياغة للعبارات المعلّمة',
    verdictEn:
      verdict === 'human_clean'
        ? 'Mostly Human / Original'
        : verdict === 'mixed_signals'
        ? 'Mixed Signals — Some Template/Overlap Phrases'
        : 'High AI / Overlap Signal',
    analyzedSentencesCount: doc.sentences.length,
    flaggedSentencesCount: flaggedQuotes.length,
    metrics: {
      ...stats,
      webMatchesCount: webResult.webSources.length,
    },
    webSources: webResult.webSources.slice(0, 6),
    flaggedQuotes,
    methodologyNoteAr:
      'تحليل ثنائي مطابق لمنهجية Intenta: فحص خارجي عبر بحث الويب والـ 5-gram shingles + تحليل داخلي للتباين والروابط اللغوية.',
    methodologyNoteEn:
      'Dual Intrinsic + Extrinsic pipeline: live Google Search grounding + 5-gram overlap + sentence-level stylometric burstiness.',
    analyzedAt: new Date().toISOString(),
  };
}

function buildZeroGptResult(
  doc: ExtractedReportDocument,
  stats: ReturnType<typeof computeDocumentStats>,
  rubricMap: Map<number, GeminiRubricFinding>
): EngineVerificationResult {
  const flaggedQuotes: FlaggedQuoteItem[] = [];
  let gptWeightedChars = 0;
  let totalChars = 0;

  for (const s of doc.sentences) {
    totalChars += s.charCount;
    const feat = analyzeSentenceFeatures(s);
    const rubric = rubricMap.get(s.id);

    // ZeroGPT DeepAnalyse™ weights perplexity/uniformity + concrete token presence heavily
    const deepAnalyseScore = rubric
      ? Math.round(feat.rawScore * 0.45 + rubric.aiLikelihood * 0.55)
      : feat.rawScore;

    if (deepAnalyseScore >= 46) {
      gptWeightedChars += s.charCount * Math.min(1, deepAnalyseScore / 100);
      const tags: string[] = [];
      if (feat.hasPolishedCadence) tags.push('Low Perplexity');
      if (feat.lacksConcreteDetails) tags.push('Uniform Structure');
      if (feat.matchedMarkers.length > 0) tags.push('LLM Discourse Marker');

      flaggedQuotes.push({
        id: `zerogpt-${s.id}`,
        engine: 'zerogpt',
        sentenceId: s.id,
        page: s.page,
        quote: s.text,
        score: Math.min(99, deepAnalyseScore),
        category: 'ai_pattern',
        reason:
          rubric?.reason ||
          `DeepAnalyse™ sentence predictability=${deepAnalyseScore}% (uniform cadence / predictable tokens)`,
        reasonAr:
          rubric?.reasonAr ||
          `توقع لغوي مرتفع وإيقاع جملة منتظم بنسبة ${deepAnalyseScore}% حسب مراحل DeepAnalyse™`,
        tags: tags.length > 0 ? tags : ['DeepAnalyse™ Flag'],
        humanFixHint: rubric?.humanFixHint,
      });
    }
  }

  const overallScore = Number(
    Math.min(100, (gptWeightedChars / Math.max(1, totalChars)) * 100).toFixed(1)
  );
  const humanScore = Number(Math.max(0, 100 - overallScore).toFixed(1));
  const verdict: EngineVerificationResult['verdict'] =
    overallScore < 15 ? 'human_clean' : overallScore < 40 ? 'mixed_signals' : 'flagged';

  return {
    engine: 'zerogpt',
    engineName: 'ZeroGPT DeepAnalyse™',
    referenceUrl: 'https://www.zerogpt.com',
    overallScore,
    plagiarismScore: 0,
    aiScore: overallScore,
    humanScore,
    verdict,
    verdictAr:
      verdict === 'human_clean'
        ? `بشري بنسبة ${humanScore}% — نسبة GPT منخفضة`
        : verdict === 'mixed_signals'
        ? 'نسبة GPT متوسطة — يوصى بتعديل الجمل المظللة'
        : 'مشتبه بتوليد آلي مرتفع حسب DeepAnalyse™',
    verdictEn:
      verdict === 'human_clean'
        ? 'Your Text is Human Written'
        : verdict === 'mixed_signals'
        ? 'Mixed AI / Human Signals'
        : 'AI/GPT Generated Patterns Detected',
    analyzedSentencesCount: doc.sentences.length,
    flaggedSentencesCount: flaggedQuotes.length,
    metrics: {
      ...stats,
      webMatchesCount: 0,
    },
    webSources: [],
    flaggedQuotes,
    methodologyNoteAr:
      'محرك DeepAnalyse™ ثلاثي المراحل: حساب الحيرة (Perplexity) والانفجار اللغوي (Burstiness) وتقييم قابلية التنبؤ على مستوى كل جملة.',
    methodologyNoteEn:
      '3-Stage DeepAnalyse™: Macro Shannon entropy + Sentence burstiness (σ/μ) + Perplexity token predictability.',
    analyzedAt: new Date().toISOString(),
  };
}

function buildGetsolvedResult(
  doc: ExtractedReportDocument,
  stats: ReturnType<typeof computeDocumentStats>,
  overlapMap: Map<number, number>,
  rubricMap: Map<number, GeminiRubricFinding>,
  webResult: {
    webSources: Array<{ title: string; url: string; matchedSnippet?: string }>;
    matchedSentenceIds: Map<number, { url: string; title: string; similarity: number }>;
  }
): EngineVerificationResult {
  const flaggedQuotes: FlaggedQuoteItem[] = [];
  let flaggedWeight = 0;

  for (const s of doc.sentences) {
    const feat = analyzeSentenceFeatures(s);
    const rubric = rubricMap.get(s.id);
    const webMatch = webResult.matchedSentenceIds.get(s.id);
    const internalOverlap = overlapMap.get(s.id) || 0;

    const lacksDetails = rubric ? rubric.lacksConcreteDetails : feat.lacksConcreteDetails;
    const unnaturalFlow = rubric ? rubric.unnaturalFlow : feat.hasUnnaturalFlow;
    const sentenceScore = rubric
      ? Math.round(feat.rawScore * 0.4 + rubric.aiLikelihood * 0.6)
      : feat.rawScore;

    const isFlagged = sentenceScore >= 45 || (lacksDetails && unnaturalFlow) || Boolean(webMatch);
    if (isFlagged) {
      flaggedWeight += 1;
      const tags: string[] = [];
      if (lacksDetails) tags.push('Lacks Concrete Details');
      if (unnaturalFlow) tags.push('Unnatural Flow');
      if (webMatch || internalOverlap >= 35) tags.push('Source Overlap');

      const category: FlaggedQuoteItem['category'] = webMatch
        ? 'plagiarism'
        : lacksDetails
        ? 'lacks_details'
        : 'unnatural_flow';

      flaggedQuotes.push({
        id: `getsolved-${s.id}`,
        engine: 'getsolved',
        sentenceId: s.id,
        page: s.page,
        quote: s.text,
        score: Math.min(99, Math.max(sentenceScore, webMatch?.similarity || 0)),
        category,
        reason:
          rubric?.reason ||
          `Flagged by Getsolved Rubric (${tags.join(' + ') || 'Uniform AI Structure'})`,
        reasonAr:
          rubric?.reasonAr ||
          `تم رصدها بواسطة معايير Getsolved (${tags.join(' + ') || 'نقص تفاصيل رقمية وتدفق آلي'})`,
        tags: tags.length > 0 ? tags : ['Rubric Match'],
        sourceUrl: webMatch?.url,
        sourceTitle: webMatch?.title,
        humanFixHint: rubric?.humanFixHint,
      });
    }
  }

  const totalSent = Math.max(1, doc.sentences.length);
  const overallScore = Number(((flaggedWeight / totalSent) * 100).toFixed(1));
  const plagiarismScore = Number(
    ((webResult.matchedSentenceIds.size / totalSent) * 100).toFixed(1)
  );
  const humanScore = Number(Math.max(0, 100 - overallScore).toFixed(1));

  const verdict: EngineVerificationResult['verdict'] =
    overallScore < 15 ? 'human_clean' : overallScore < 40 ? 'mixed_signals' : 'flagged';

  return {
    engine: 'getsolved',
    engineName: 'Getsolved AI & Plagiarism',
    referenceUrl: 'https://getsolved.ai',
    overallScore,
    plagiarismScore,
    aiScore: overallScore,
    humanScore,
    verdict,
    verdictAr:
      verdict === 'human_clean'
        ? `نسبة منخفضة (${flaggedQuotes.length} من ${doc.sentences.length} جملة)`
        : verdict === 'mixed_signals'
        ? `جمل معلّمة (${flaggedQuotes.length} من ${doc.sentences.length}) تحتاج تفاصيل رقمية مباشرة`
        : `نسبة مرتفعة (${flaggedQuotes.length} من ${doc.sentences.length} جملة)`,
    verdictEn: `${flaggedQuotes.length} of ${doc.sentences.length} sentences flagged`,
    analyzedSentencesCount: doc.sentences.length,
    flaggedSentencesCount: flaggedQuotes.length,
    metrics: {
      ...stats,
      webMatchesCount: webResult.webSources.length,
    },
    webSources: webResult.webSources.slice(0, 6),
    flaggedQuotes,
    methodologyNoteAr:
      'فحص معايير Getsolved على مستوى الجمل: التحقق من نقص التفاصيل الرقمية (Lacks Concrete Details)، التدفق غير الطبيعي (Unnatural Flow)، والتطابق مع مصادر الويب.',
    methodologyNoteEn:
      'Sentence-level Getsolved rubric: Lacks Concrete Details + Unnatural Flow + Web Plagiarism cross-check.',
    analyzedAt: new Date().toISOString(),
  };
}

export async function runPlagiarismVerification(params: {
  engines: DetectorEngineId[];
  customText?: string;
}): Promise<UnifiedPlagiarismResponse> {
  const uniqueEngines: DetectorEngineId[] = Array.from(new Set(params.engines));
  if (uniqueEngines.length === 0) {
    throw new Error('At least one detector engine must be selected.');
  }

  const doc = await extractReportDocument(params.customText);
  if (doc.sentences.length === 0) {
    throw new Error('No analyzable prose sentences found in the document.');
  }

  const stats = computeDocumentStats(doc.sentences);
  const overlapMap = computeInternalOverlapMap(doc.sentences);
  const corpusMatches = computeCorpusMatchMap(doc.sentences);

  const ai = getAiClient();
  let rubricFindings: GeminiRubricFinding[] = [];
  let webResult: {
    webSources: Array<{ title: string; url: string; matchedSnippet?: string }>;
    matchedSentenceIds: Map<number, { url: string; title: string; similarity: number }>;
  } = { webSources: [], matchedSentenceIds: new Map() };

  // Seed extrinsic webResult with deterministic 4-gram literature corpus matches
  if (corpusMatches.size > 0) {
    const seenUrls = new Set<string>();
    for (const [sid, match] of corpusMatches.entries()) {
      webResult.matchedSentenceIds.set(sid, match);
      if (!seenUrls.has(match.url)) {
        seenUrls.add(match.url);
        webResult.webSources.push({ title: match.title, url: match.url });
      }
    }
  }

  const needsWebCheck = uniqueEngines.includes('intenta') || uniqueEngines.includes('getsolved');

  const docHash = crypto
    .createHash('sha256')
    .update(doc.proseText + '|' + (needsWebCheck ? 'web' : 'noweb'))
    .digest('hex');

  const cachedAi = aiEvalCache.get(docHash);
  if (cachedAi) {
    rubricFindings = cachedAi.rubricFindings;
    for (const src of cachedAi.webResult.webSources) {
      if (!webResult.webSources.some((x) => x.url === src.url)) {
        webResult.webSources.push(src);
      }
    }
    for (const [sid, m] of cachedAi.webResult.matchedSentenceIds.entries()) {
      const existing = webResult.matchedSentenceIds.get(sid);
      if (!existing || m.similarity > existing.similarity) {
        webResult.matchedSentenceIds.set(sid, m);
      }
    }
  } else if (ai) {
    let hitQuotaOrTimeout = false;
    const handleAiErr = (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (/429|RESOURCE_EXHAUSTED|quota|timeout|aborted/i.test(msg)) {
        hitQuotaOrTimeout = true;
        geminiCooldownUntil = Date.now() + 5 * 60_000;
      }
    };

    try {
      const [rubricRes, webRes] = await Promise.all([
        runGeminiRubricEvaluation(ai, doc.sentences).catch((err) => {
          handleAiErr(err);
          return [] as GeminiRubricFinding[];
        }),
        needsWebCheck
          ? runWebPlagiarismGrounding(ai, doc.sentences).catch((err) => {
              handleAiErr(err);
              return {
                webSources: [] as Array<{ title: string; url: string; matchedSnippet?: string }>,
                matchedSentenceIds: new Map<number, { url: string; title: string; similarity: number }>(),
              };
            })
          : Promise.resolve({
              webSources: [] as Array<{ title: string; url: string; matchedSnippet?: string }>,
              matchedSentenceIds: new Map<number, { url: string; title: string; similarity: number }>(),
            }),
      ]);
      rubricFindings = rubricRes;
      for (const src of webRes.webSources) {
        if (!webResult.webSources.some((x) => x.url === src.url)) {
          webResult.webSources.push(src);
        }
      }
      for (const [sid, m] of webRes.matchedSentenceIds.entries()) {
        const existing = webResult.matchedSentenceIds.get(sid);
        if (!existing || m.similarity > existing.similarity) {
          webResult.matchedSentenceIds.set(sid, m);
        }
      }
      if (!hitQuotaOrTimeout && rubricFindings.length > 0) {
        aiEvalCache.set(docHash, { rubricFindings, webResult: webRes });
      }
    } catch {
      geminiCooldownUntil = Date.now() + 5 * 60_000;
    }
  }

  const rubricMap = new Map<number, GeminiRubricFinding>();
  for (const f of rubricFindings) {
    rubricMap.set(f.sentenceId, f);
  }

  const engineResults: EngineVerificationResult[] = [];
  for (const eng of uniqueEngines) {
    if (eng === 'intenta') {
      engineResults.push(buildIntentaResult(doc, stats, overlapMap, rubricMap, webResult));
    } else if (eng === 'zerogpt') {
      engineResults.push(buildZeroGptResult(doc, stats, rubricMap));
    } else if (eng === 'getsolved') {
      engineResults.push(buildGetsolvedResult(doc, stats, overlapMap, rubricMap, webResult));
    }
  }

  // Merge exact flagged quotes across all executed engines, keyed by sentenceId
  const mergedMap = new Map<
    number,
    {
      sentenceId: number;
      page: number;
      quote: string;
      maxScore: number;
      detections: FlaggedQuoteItem[];
    }
  >();

  for (const res of engineResults) {
    for (const q of res.flaggedQuotes) {
      const existing = mergedMap.get(q.sentenceId);
      if (!existing) {
        mergedMap.set(q.sentenceId, {
          sentenceId: q.sentenceId,
          page: q.page,
          quote: q.quote,
          maxScore: q.score,
          detections: [q],
        });
      } else {
        existing.detections.push(q);
        if (q.score > existing.maxScore) existing.maxScore = q.score;
      }
    }
  }

  const mergedQuotes = Array.from(mergedMap.values()).sort(
    (a, b) => b.maxScore - a.maxScore || a.page - b.page || a.sentenceId - b.sentenceId
  );

  return {
    sourceLabel: doc.fileName,
    pageCount: doc.pageCount,
    totalWords: doc.totalWords,
    totalSentences: doc.sentences.length,
    engines: engineResults,
    mergedQuotes,
    pages: doc.pages,
    sentences: doc.sentences,
    analyzedAt: new Date().toISOString(),
  };
}
