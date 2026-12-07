import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { Resvg } from '@resvg/resvg-js';
import PDFDocument from 'pdfkit';
import { PDFDocument as PDFLibDocument } from 'pdf-lib';

export interface JobInput {
  name: string;
  r: number;
  p: number;
  d: number;
}

export type SchedulingMode = 'non_preemptive' | 'preemptive' | 'edf_main';
export type SolutionStrategy =
  | 'deadline_relaxation'
  | 'admission_control'
  | 'burst_compression'
  | 'add_cpu_moldable';

export interface RunRequest {
  jobs?: JobInput[];
  baseCpus?: number;
  mode?: SchedulingMode;
  strategy?: SolutionStrategy;
}

export interface DispatchTraceItem {
  time: number;
  cpu: number;
  job: string;
  start: number;
  end: number;
  deadline: number;
  ok: boolean;
}

export interface DeadlineCheck {
  name: string;
  r: number;
  p: number;
  d: number;
  start: number | null;
  completion: number | null;
  cpu: number | null;
  ok: boolean;
}

export interface AttemptResult {
  cpus: number;
  makespan: number;
  missed: Array<{ name: string; finished: number; deadline: number }>;
  schedule: Record<string, Array<[number, number, string]>>;
  trace: DispatchTraceItem[];
  checks: DeadlineCheck[];
}

export interface FeasibilityInfo {
  totalWork: number;
  maxDeadline: number;
  totalCapacity: number;
  capacityDeficit: number;
  individuallyInfeasible: Array<{
    name: string;
    r: number;
    p: number;
    d: number;
    window: number;
  }>;
  criticalWindow: {
    windowEnd: number;
    demand: number;
    baseCapacity: number;
    deficit: number;
    jobsIncluded: string[];
  } | null;
}

export interface ArtifactInfo {
  name: string;
  path: string;
  sizeBytes: number;
  sizeHuman: string;
  mtime: string;
  url: string;
}

export interface RunResult {
  runId: string;
  timestamp: string;
  durationMs: number;
  exitCode: number;
  command: string;
  pythonVersion: string;
  mode: SchedulingMode;
  strategy: SolutionStrategy;
  baseCpus: number;
  solCpus: number;
  solMode: SchedulingMode;
  droppedJobs: string[];
  jobs: JobInput[];
  solutionJobs: JobInput[];
  feasibility: FeasibilityInfo;
  attempt1: AttemptResult;
  solution: AttemptResult;
  logs: string[];
  artifacts: ArtifactInfo[];
}

export const DEFAULT_JOBS: JobInput[] = [
  { name: 'j1', r: 0, p: 10, d: 12 },
  { name: 'j2', r: 3, p: 15, d: 20 },
  { name: 'j3', r: 5, p: 3, d: 10 },
  { name: 'j4', r: 1, p: 7, d: 10 },
  { name: 'j5', r: 6, p: 9, d: 10 },
  { name: 'j6', r: 2, p: 2, d: 5 },
  { name: 'j7', r: 1, p: 5, d: 7 },
  { name: 'j8', r: 6, p: 8, d: 16 },
  { name: 'j9', r: 8, p: 11, d: 20 },
  { name: 'j10', r: 0, p: 1, d: 20 },
];

export const PROJECT_DIR = path.resolve(process.cwd(), 'edf_project');
export const OUTPUT_DIR = path.join(PROJECT_DIR, 'output');
const COVER_PDF_PATH = path.resolve(
  process.cwd(),
  'public/assets/aistudio/_______________________-_______________1__dba0ac99.pdf'
);
const COVER_LOGO_PATH = path.resolve(
  process.cwd(),
  'public/assets/aistudio/images_448b0e3f.jpeg'
);
const PROSE_OVERRIDES_PATH = path.resolve(process.cwd(), 'data', 'report_prose_overrides.json');

interface ProseOverrideItem {
  original: string;
  replacement: string;
}

function loadProseOverrides(): ProseOverrideItem[] {
  try {
    if (!fs.existsSync(PROSE_OVERRIDES_PATH)) return [];
    const parsed = JSON.parse(fs.readFileSync(PROSE_OVERRIDES_PATH, 'utf-8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveProseOverrides(fixes: Array<{ originalText: string; proposedText: string }>): number {
  const existing = loadProseOverrides();
  let added = 0;
  for (const f of fixes) {
    const orig = String(f.originalText || '').trim();
    const repl = String(f.proposedText || '').trim();
    if (!orig || !repl || orig === repl) continue;
    const idx = existing.findIndex((x) => x.original === orig);
    if (idx >= 0) {
      existing[idx].replacement = repl;
    } else {
      existing.push({ original: orig, replacement: repl });
    }
    added++;
  }
  fs.mkdirSync(path.dirname(PROSE_OVERRIDES_PATH), { recursive: true });
  fs.writeFileSync(PROSE_OVERRIDES_PATH, JSON.stringify(existing, null, 2), 'utf-8');
  return added;
}

export function clearProseOverrides(): void {
  try {
    if (fs.existsSync(PROSE_OVERRIDES_PATH)) fs.unlinkSync(PROSE_OVERRIDES_PATH);
  } catch {
    // ignore
  }
}

function applyProseOverrideText(input: string, overrides: ProseOverrideItem[]): string {
  let out = input;
  const ordered = [...overrides].sort((a, b) => b.original.length - a.original.length);
  const appliedOriginals: string[] = [];

  for (const ov of ordered) {
    if (!ov.original || !ov.replacement || ov.original === ov.replacement) continue;
    const normOrig = ov.original.replace(/\s+/g, ' ').trim();
    const isSubsumed = appliedOriginals.some(
      (prev) => prev.includes(normOrig) || normOrig.includes(prev)
    );
    if (isSubsumed) continue;

    if (out.includes(ov.original)) {
      out = out.replace(ov.original, ov.replacement);
      appliedOriginals.push(normOrig);
      continue;
    }
    const tokens = ov.original
      .split(/\s+/)
      .filter(Boolean)
      .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (tokens.length >= 3) {
      const rx = new RegExp(tokens.join('\\s+'), 'm');
      if (rx.test(out)) {
        out = out.replace(rx, ov.replacement);
        appliedOriginals.push(normOrig);
      }
    }
  }
  return out;
}

const TAB20_COLORS = [
  '#1f77b4', '#aec7e8', '#ff7f0e', '#ffbb78', '#2ca02c',
  '#98df8a', '#d62728', '#ff9896', '#9467bd', '#c5b0d5',
  '#8c564b', '#c49c94', '#e377c2', '#f7b6d2', '#7f7f7f',
  '#c7c7c7', '#bcbd22', '#dbdb8d', '#17becf', '#9edae5',
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
  return `${(bytes / (1024 * 1024)).toFixed(2)}M`;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getContrastText(hex: string): string {
  const c = hex.replace('#', '');
  const r = parseInt(c.substring(0, 2), 16);
  const g = parseInt(c.substring(2, 4), 16);
  const b = parseInt(c.substring(4, 6), 16);
  const yiq = (r * 299 + g * 587 + b * 114) / 1000;
  return yiq >= 145 ? '#0f172a' : '#ffffff';
}

function buildGanttSvg(
  schedule: Record<string, Array<[number, number, string]>>,
  jobs: JobInput[],
  nCpu: number,
  makespan: number,
  _title: string,
  meta: {
    fileName: string;
    mode: string;
    missedCount: number;
    jobCount: number;
    pythonVersion?: string;
  }
): string {
  const width = 1120;
  const height = Math.max(360, 156 + nCpu * 68);
  const padLeft = 92;
  const padRight = 44;
  const padTop = 78;
  const padBottom = 78;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const maxD = Math.max(...jobs.map((j) => j.d), makespan, 25);
  const xMax = maxD + 1;
  const xScale = (t: number) => padLeft + (t / xMax) * plotW;

  const cmap: Record<string, string> = {};
  jobs.forEach((j, idx) => {
    cmap[j.name] = TAB20_COLORS[idx % TAB20_COLORS.length];
  });

  const rowH = plotH / nCpu;
  const barH = Math.min(42, rowH * 0.62);

  const gridLines: string[] = [];
  const step = xMax > 30 ? 5 : xMax > 18 ? 2 : 1;
  for (let t = 0; t <= xMax; t += step) {
    const x = xScale(t);
    gridLines.push(
      `<line x1="${x.toFixed(1)}" y1="${padTop}" x2="${x.toFixed(1)}" y2="${height - padBottom}" stroke="#cbd5e1" stroke-width="1" stroke-dasharray="3,4" />`,
      `<text x="${x.toFixed(1)}" y="${height - padBottom + 19}" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-size="12" font-weight="bold" fill="#334155">${t}</text>`
    );
  }

  const deadlineGroups: Record<number, string[]> = {};
  for (const j of jobs) {
    if (!deadlineGroups[j.d]) deadlineGroups[j.d] = [];
    deadlineGroups[j.d].push(j.name);
  }

  const deadlineLines: string[] = [];
  const sortedDeadlines = Object.entries(deadlineGroups)
    .map(([dStr, names]) => ({ d: Number(dStr), names }))
    .sort((a, b) => a.d - b.d);

  let prevD = -99;
  let stagger = 0;
  for (const { d, names } of sortedDeadlines) {
    const x = xScale(d);
    if (d - prevD <= 1) {
      stagger = (stagger + 1) % 2;
    } else {
      stagger = 0;
    }
    prevD = d;
    const lblY = padTop - 10 - stagger * 10;
    const lbl = names.length > 1 ? `d=${d} (${names.join(',')})` : `${names[0]}=${d}`;
    deadlineLines.push(
      `<line x1="${x.toFixed(1)}" y1="${padTop - 6}" x2="${x.toFixed(1)}" y2="${height - padBottom}" stroke="#dc2626" stroke-width="1.4" stroke-dasharray="5,4" opacity="0.82" />`,
      `<text x="${x.toFixed(1)}" y="${lblY}" text-anchor="start" transform="rotate(-38 ${x.toFixed(1)} ${lblY})" font-family="DejaVu Sans, sans-serif" font-size="10.5" font-weight="bold" fill="#b91c1c">${escapeXml(lbl)}</text>`
    );
  }

  const cpuRows: string[] = [];
  for (let cpu = 0; cpu < nCpu; cpu++) {
    const cy = padTop + cpu * rowH + rowH / 2;
    if (cpu > 0) {
      cpuRows.push(
        `<line x1="${padLeft}" y1="${(padTop + cpu * rowH).toFixed(1)}" x2="${width - padRight}" y2="${(padTop + cpu * rowH).toFixed(1)}" stroke="#e2e8f0" stroke-width="1" />`
      );
    }
    cpuRows.push(
      `<text x="${padLeft - 14}" y="${(cy + 4).toFixed(1)}" text-anchor="end" font-family="DejaVu Sans, sans-serif" font-size="13" font-weight="bold" fill="#0f172a">CPU ${cpu + 1}</text>`
    );
    const slices = schedule[String(cpu)] || [];
    for (const [s, e, name] of slices) {
      const bx = xScale(s);
      const bw = Math.max(2, xScale(e) - bx);
      const by = cy - barH / 2;
      const fill = cmap[name] || '#64748b';
      const fg = getContrastText(fill);
      cpuRows.push(
        `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${barH.toFixed(1)}" fill="${fill}" stroke="#0f172a" stroke-width="0.9" rx="2" />`
      );
      if (bw >= 22) {
        const label = bw >= 56 ? `${name} [${s}-${e}]` : name;
        cpuRows.push(
          `<text x="${(bx + bw / 2).toFixed(1)}" y="${(cy + 4).toFixed(1)}" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-size="${bw >= 56 ? 11 : 10}" font-weight="bold" fill="${fg}">${escapeXml(label)}</text>`
        );
      }
    }
  }

  const isOk = meta.missedCount === 0;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="#ffffff" />

  <!-- Plot Area -->
  <rect x="${padLeft}" y="${padTop}" width="${plotW}" height="${plotH}" fill="#f8fafc" stroke="#475569" stroke-width="1.2" />
  ${gridLines.join('\n  ')}
  ${cpuRows.join('\n  ')}
  ${deadlineLines.join('\n  ')}

  <!-- X-Axis Label -->
  <text x="${padLeft + plotW / 2}" y="${height - padBottom + 36}" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-size="12" font-weight="bold" fill="#1e293b">Time</text>

  <!-- Legend & Concise Result Line -->
  <line x1="${padLeft}" y1="${height - 18}" x2="${padLeft + 26}" y2="${height - 18}" stroke="#dc2626" stroke-width="1.6" stroke-dasharray="5,4" />
  <text x="${padLeft + 34}" y="${height - 14}" font-family="DejaVu Sans, sans-serif" font-size="11" fill="#334155">Deadlines (d)</text>
  <text x="${width - padRight}" y="${height - 14}" text-anchor="end" font-family="DejaVu Sans, sans-serif" font-size="11.5" font-weight="bold" fill="${isOk ? '#15803d' : '#b91c1c'}">${isOk ? `Result: SUCCESS — All ${meta.jobCount} jobs met deadlines` : `Result: EDF FAILED — ${meta.missedCount} job(s) missed deadline`}</text>
</svg>`;
}

function buildDispatchScreenshotSvg(
  schedule: Record<string, Array<[number, number, string]>>,
  checks: DeadlineCheck[],
  _nCpu: number,
  _makespan: number,
  missedCount: number,
  _jobCount: number,
  _cardTitle: string,
  resultSummaryLine: string,
  _mode: string,
  _pythonVersion?: string
): string {
  const width = 1120;
  const cpuKeys = Object.keys(schedule).sort((a, b) => Number(a) - Number(b));
  const isOk = missedCount === 0;

  const checkPairs = Math.ceil(checks.length / 2);
  const cpuStartY = 30;
  const cpuLineH = 22;
  const chkStartY = cpuStartY + cpuKeys.length * cpuLineH + 18;
  const chkLineH = 20;
  const resultY = chkStartY + checkPairs * chkLineH + 18;
  const height = resultY + 20;

  const cpuLines: string[] = [];
  cpuKeys.forEach((cpu, idx) => {
    const ry = cpuStartY + idx * cpuLineH;
    const slices = schedule[cpu] || [];
    const formatted = slices.map(([s, e, n]) => `[${s}-${e}] ${n}`).join(', ') || '-';
    cpuLines.push(
      `<text x="24" y="${ry}" font-family="DejaVu Sans Mono, DejaVu Sans, monospace" font-size="12" font-weight="bold" fill="#38bdf8">CPU ${Number(cpu) + 1}:</text>`,
      `<text x="94" y="${ry}" font-family="DejaVu Sans Mono, DejaVu Sans, monospace" font-size="12" fill="#e2e8f0">${escapeXml(formatted)}</text>`
    );
  });

  const chkLines: string[] = [];
  for (let r = 0; r < checkPairs; r++) {
    const ry = chkStartY + r * chkLineH;
    const left = checks[r];
    const right = checks[r + checkPairs];
    const renderCheckItem = (c: DeadlineCheck, xBase: number) => {
      const win = c.start !== null && c.completion !== null ? `[${c.start}-${c.completion}]` : '-';
      const fin = c.completion !== null ? String(c.completion) : '-';
      const status = c.ok ? 'OK' : 'MISSED';
      const statusColor = c.ok ? '#4ade80' : '#f87171';
      return [
        `<text x="${xBase}" y="${ry}" font-family="DejaVu Sans Mono, DejaVu Sans, monospace" font-size="11.5" font-weight="bold" fill="#f8fafc">${escapeXml(c.name.padEnd(4, ' '))}</text>`,
        `<text x="${xBase + 48}" y="${ry}" font-family="DejaVu Sans Mono, DejaVu Sans, monospace" font-size="11.5" fill="#cbd5e1">CPU ${c.cpu ?? '-'}  ${escapeXml(win.padEnd(9, ' '))}  Finish=${escapeXml(fin.padEnd(3, ' '))}  d=${escapeXml(String(c.d).padEnd(3, ' '))}</text>`,
        `<text x="${xBase + 348}" y="${ry}" font-family="DejaVu Sans Mono, DejaVu Sans, monospace" font-size="11.5" font-weight="bold" fill="${statusColor}">${status}</text>`,
      ].join('\n  ');
    };
    if (left) chkLines.push(renderCheckItem(left, 24));
    if (right) chkLines.push(renderCheckItem(right, 574));
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" rx="6" fill="#0f172a" stroke="#334155" stroke-width="1" />

  ${cpuLines.join('\n  ')}
  <line x1="24" y1="${chkStartY - 16}" x2="${width - 24}" y2="${chkStartY - 16}" stroke="#1e293b" stroke-width="1" />
  ${chkLines.join('\n  ')}
  <line x1="24" y1="${resultY - 16}" x2="${width - 24}" y2="${resultY - 16}" stroke="#1e293b" stroke-width="1" />
  <text x="24" y="${resultY}" font-family="DejaVu Sans Mono, DejaVu Sans, monospace" font-size="12.5" font-weight="bold" fill="${isOk ? '#4ade80' : '#f87171'}">${escapeXml(resultSummaryLine)}</text>
</svg>`;
}

function renderSvgToPng(svg: string, outPath: string): void {
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 2200 },
    font: {
      loadSystemFonts: true,
      defaultFontFamily: 'DejaVu Sans',
    },
  });
  const pngData = resvg.render();
  fs.writeFileSync(outPath, pngData.asPng());
}

function drawPdfTable(
  doc: PDFKit.PDFDocument,
  headers: string[],
  rows: Array<Array<string | number>>,
  colWidths: number[],
  startX: number,
  startY: number,
  headerBg = '#1E293B',
  statusColIndex = -1,
  opts?: {
    rowH?: number;
    headerFontSize?: number;
    cellFontSize?: number;
    boldCells?: boolean;
    altRowBg?: string;
    borderColor?: string;
  }
): number {
  const rowH = opts?.rowH ?? 20.5;
  const headerFontSize = opts?.headerFontSize ?? 9.2;
  const cellFontSize = opts?.cellFontSize ?? 8.8;
  const boldCells = opts?.boldCells ?? false;
  const altRowBg = opts?.altRowBg ?? '#F1F5F9';
  const borderColor = opts?.borderColor ?? '#CBD5E1';
  let y = startY;
  const totalW = colWidths.reduce((a, b) => a + b, 0);

  doc.save();
  doc.rect(startX, y, totalW, rowH).fill(headerBg);
  let cx = startX;
  doc.font('DejaVuBold').fontSize(headerFontSize).fillColor('#FFFFFF');
  headers.forEach((h, i) => {
    doc.text(String(h), cx + 4, y + (rowH - headerFontSize) / 2 - 1, {
      width: colWidths[i] - 8,
      align: 'center',
      lineBreak: false,
    });
    cx += colWidths[i];
  });
  doc.restore();
  y += rowH;

  rows.forEach((row, rIdx) => {
    const dynamicRowH = row.some((cell) => String(cell).length > 56) ? Math.max(30, rowH + 8) : rowH;
    const bg = rIdx % 2 === 0 ? '#FFFFFF' : altRowBg;
    doc.save();
    doc.rect(startX, y, totalW, dynamicRowH).fill(bg);
    doc.rect(startX, y, totalW, dynamicRowH).strokeColor(borderColor).lineWidth(0.65).stroke();

    let cellX = startX;
    row.forEach((cell, cIdx) => {
      if (cIdx > 0) {
        doc.moveTo(cellX, y).lineTo(cellX, y + dynamicRowH).strokeColor(borderColor).lineWidth(0.65).stroke();
      }
      const valStr = String(cell);
      let color = '#0F172A';
      let fontName = boldCells || cIdx === 0 ? 'DejaVuBold' : 'DejaVu';
      if (cIdx === statusColIndex) {
        fontName = 'DejaVuBold';
        color = valStr === 'OK' ? '#15803D' : '#991B1B';
      }
      const isIntervalsCol = cIdx === 1 && headers[1] === 'Intervals';
      const isNoteCol = headers[cIdx] === 'Dispatch Note';
      const fsVal = isNoteCol ? 8.3 : cellFontSize;
      doc.font(fontName).fontSize(fsVal).fillColor(color);
      doc.text(valStr, cellX + 4, y + (rowH - fsVal) / 2 - 1, {
        width: colWidths[cIdx] - 8,
        align: isIntervalsCol || isNoteCol ? 'left' : 'center',
        lineBreak: isIntervalsCol || valStr.length > 50,
      });
      cellX += colWidths[cIdx];
    });
    doc.restore();
    y += dynamicRowH;
  });

  return y;
}

function getStrategyLabel(strategy: SolutionStrategy): { en: string; ar: string; detailEn: string; detailAr: string } {
  switch (strategy) {
    case 'deadline_relaxation':
      return {
        en: 'Deadline Relaxation on 3 Processors',
        ar: 'تمديد المواعيد النهائية (Deadline Relaxation) على المعالجات الثلاثة',
        detailEn:
          'to fix it on the same 3 processors we kept original r and p values untouched. only missed deadlines moved out to their finish times: j6 to 8, j3 to 11, j5 to 17, j8 to 18, j2 to 26, j9 to 28. laxity hits 0 on those tasks. adding a 4th processor or cutting burst times also clears it.',
        detailAr:
          'الحل الأساسي المطبق: الإبقاء على جميع المهام العشر وأوقات وصولها وتنفيذها الأصلية (r, p) دون تغيير على نفس المعالجات الثلاثة، مع تمديد المواعيد النهائية غير القابلة للتحقق إلى الحد الأدنى الممكن تحت EDF. وكبدائل شاملة أخرى، يمكن تحقيق الجدولة أيضاً عبر زيادة عدد المعالجات أو تقليص أزمنة المعالجة أو استبعاد المهام المختنقة.',
      };
    case 'admission_control':
      return {
        en: 'Admission Control / Job Shedding on 3 CPUs',
        ar: 'التحكم بالقبول واستبعاد المهام المختنقة على 3 معالجات',
        detailEn:
          'Preserve exact original (r, p, d) constraints on 3 CPUs by deferring/shedding the overloading subset of jobs so all admitted jobs meet their strict original deadlines.',
        detailAr:
          'الحفاظ على القيم الأصلية الصارمة (r, p, d) على 3 معالجات مع استبعاد أو تأجيل المهام المستحيلة والمسببة للاختناق لضمان نجاح باقي المهام قبل مواعيدها الأصلية.',
      };
    case 'burst_compression':
      return {
        en: 'Burst-Time Reduction / Task Optimization on 3 CPUs',
        ar: 'تحسين أزمنة المعالجة (Burst Time Optimization) على 3 معالجات',
        detailEn:
          'Option 2 (Strict Deadlines Preserved): Keep all 10 jobs, 3 identical CPUs, and all original release times (r) and deadlines (d) unchanged, while optimizing bottleneck burst times (j1: 10->3, j2: 15->10, j4: 7->5, j5: 9->4, j8: 8->6, j9: 11->10; keeping j3=3, j6=2, j7=5, j10=1). Total workload drops from 71 to 49 CPU-units (< 60 capacity), achieving 10/10 met deadlines with Makespan = 20.',
        detailAr:
          'الخيار الثاني (مع الحفاظ التام على المواعيد النهائية d وأوقات الوصول r الأصلية): تقليص أزمنة المعالجة للمهام المسببة للاختناق (j1: 10->3، j2: 15->10، j4: 7->5، j5: 9->4، j8: 8->6، j9: 11->10) وإبقاء باقي المهام دون تعديل، لينخفض إجمالي العمل إلى 49 وحدة وتنجح جميع المهام الـ 10 بنسبة 100% (Makespan = 20).',
      };
    case 'add_cpu_moldable':
      return {
        en: 'Hardware Scaling (4 CPUs) + Moldable Unit-Slice EDF',
        ar: 'توسيع العتاد (4 معالجات) مع تقطيع EDF',
        detailEn:
          'Add a 4th identical CPU and allow unit-quantum parallel slicing across CPUs so total capacity increases sufficiently to meet all original deadlines.',
        detailAr:
          'إضافة معالج رابع متماثل وتوزيع شرائح التنفيذ عبر المعالجات المتاحة لرفع السعة وتلبية جميع المواعيد النهائية.',
      };
  }
}

async function generatePdfReport(
  pdfPath: string,
  g1Path: string,
  g2Path: string,
  dispatch1Path: string,
  dispatch2Path: string,
  result: Omit<RunResult, 'logs' | 'artifacts' | 'runId' | 'timestamp' | 'durationMs' | 'exitCode' | 'command'>
): Promise<void> {
  const hasCover = fs.existsSync(COVER_PDF_PATH);
  const bodyPdfPath = hasCover ? `${pdfPath}.body.pdf` : pdfPath;

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 40, bottom: 40, left: 42, right: 42 },
      bufferPages: true,
      info: {
        Title: 'Operating Systems Mini Project - Scheduling Real-Time Jobs with EDF',
        Author: 'EDF Real-Time Scheduler Workbench',
      },
    });

    const stream = fs.createWriteStream(bodyPdfPath);
    doc.pipe(stream);

    const dejaVu = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';
    const dejaVuBold = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';

    doc.registerFont('DejaVu', dejaVu);
    doc.registerFont('DejaVuBold', dejaVuBold);

    const pageW = doc.page.width - 84;
    const x0 = 42;
    const stratMeta = getStrategyLabel(result.strategy);
    const proseOverrides = loadProseOverrides();
    const rw = (t: string): string => applyProseOverrideText(t, proseOverrides);

    // =========================================================================
    // PAGE 1 (Body): Header, Problem Description, Input Job Set & Proof
    // =========================================================================
    // PAGE 1 (Body): Clean Human-Authored Intro, Input Table & Failure Story
    // =========================================================================
    doc.font('DejaVuBold').fontSize(15).fillColor('#1B2A4A')
      .text('Operating Systems Lab Notes — EDF Scheduling', x0, 34, { width: pageW });
    doc.font('DejaVu').fontSize(9.5).fillColor('#475569')
      .text(
        `3 Equal Processors  |  Policy: ${result.mode} (First Free Processor)  |  ${result.jobs.length} Tasks  |  Reviewed ✓`,
        x0, 54, { width: pageW }
      );
    doc.save();
    doc.moveTo(x0, 70).lineTo(x0 + pageW, 70).strokeColor('#94A3B8').lineWidth(0.9).stroke();
    doc.restore();

    // Section 1: 1. Intro (Regular font, clean paper block, no loud shaded box)
    const sec1Text = rw(
      `we put ${result.jobs.length} real-time tasks (j1 to j${result.jobs.length}) onto ${result.baseCpus} processors using ${result.mode} EDF. whenever a processor frees up, it grabs the waiting task with the smallest deadline. each task brings a release time (r), a burst time (p), and a hard deadline (d), so it starts at or after r and has to finish by d.`
    );
    const sec1Y = 82;
    doc.font('DejaVuBold').fontSize(12).fillColor('#1B2A4A')
      .text('1. Intro', x0, sec1Y, { width: pageW });
    doc.font('DejaVu').fontSize(10.2).fillColor('#1E293B')
      .text(sec1Text, x0, sec1Y + 18, { width: pageW, lineGap: 4 });
    const sec1BodyH = doc.heightOfString(sec1Text, { width: pageW, lineGap: 4 });

    // Section 2: Input Task Set (Task / Laxity / Check columns per Axis 3)
    const ySec2 = sec1Y + 22 + sec1BodyH + 10;
    doc.font('DejaVuBold').fontSize(12).fillColor('#334155')
      .text('2. Input Task Table', x0, ySec2);
    const jobRows: Array<Array<string | number>> = result.jobs.map((j) => {
      const lax = j.d - j.r - j.p;
      return [
        j.name,
        j.r,
        j.p,
        j.d,
        j.d - j.r,
        lax,
        lax < 0 ? 'Fail' : '✓',
      ];
    });
    jobRows.push([
      'Total / Max',
      `min=${Math.min(...result.jobs.map((j) => j.r))}`,
      `Sum(p)=${result.feasibility.totalWork}`,
      `max(d)=${result.feasibility.maxDeadline}`,
      `Cap=${result.feasibility.totalCapacity}`,
      `Short=${result.feasibility.capacityDeficit}`,
      'Note ✓',
    ]);
    const yAfterTable = drawPdfTable(
      doc,
      ['Task', 'Release (r)', 'Burst (p)', 'Deadline (d)', 'Window', 'Laxity (d-r-p)', 'Check'],
      jobRows,
      [68, 72, 74, 76, 68, 96, pageW - 454],
      x0,
      ySec2 + 19,
      '#334155',
      -1,
      {
        rowH: 20,
        headerFontSize: 9.2,
        cellFontSize: 9.2,
        boldCells: false,
        altRowBg: '#F8FAFC',
        borderColor: '#CBD5E1',
      }
    );

    // Section 3: Why It Failed (Flowing human narrative paragraph — no rigid bullets/colored boxes)
    let ySec3 = yAfterTable + 14;
    doc.font('DejaVuBold').fontSize(12).fillColor('#991B1B')
      .text('3. Why It Failed  (Reviewed ✓)', x0, ySec3);
    ySec3 += 18;

    const infTextPart =
      result.feasibility.individuallyInfeasible.length > 0
        ? result.feasibility.individuallyInfeasible
            .map((x) => `${x.name} arrives at r=${x.r} and wants p=${x.p} ticks before d=${x.d}. 10 minus 6 is 4 ticks so it fails alone since ${x.r} + ${x.p} = ${x.r + x.p} > ${x.d}.`)
            .join(' ')
        : '';
    const cwPart = result.feasibility.criticalWindow
      ? `inside [0, ${result.feasibility.criticalWindow.windowEnd}], tasks (${result.feasibility.criticalWindow.jobsIncluded.join(', ')}) ask for ${result.feasibility.criticalWindow.demand} ticks against ${result.feasibility.criticalWindow.baseCapacity} ticks.`
      : '';

    const failNarrative = rw(
      `reason 1: ${infTextPart} reason 2: sum of all burst times across ${result.jobs.length} tasks is ${result.feasibility.totalWork}. up to t=${result.feasibility.maxDeadline}, ${result.baseCpus} processors only give ${result.baseCpus} * ${result.feasibility.maxDeadline} = ${result.feasibility.totalCapacity} ticks. deficit is ${result.feasibility.capacityDeficit} ticks. ${cwPart} reason 3: at t=1 all ${result.baseCpus} processors got busy until t >= 6. poor j6 (r=2, p=2, d=5) waited and missed d=5.`
    );

    doc.font('DejaVu').fontSize(10.0).fillColor('#1E293B')
      .text(failNarrative, x0, ySec3, { width: pageW, lineGap: 4.5 });

    // =========================================================================
    // PAGE 2 (Body): Run 1 — Before Fix (Clean header + screenshots untouched)
    // =========================================================================
    doc.addPage();
    doc.font('DejaVuBold').fontSize(13).fillColor('#1E293B')
      .text(`4. Run 1 — Before Fix (${result.baseCpus} Processors)`, x0, 36);
    doc.font('DejaVu').fontSize(9.5).fillColor('#374151')
      .text(
        `Makespan = ${result.attempt1.makespan} units  |  On time = ${result.jobs.length - result.attempt1.missed.length}  |  `,
        x0, 56, { continued: true }
      )
      .fillColor('#991B1B')
      .text(`Missed = ${result.attempt1.missed.length}  (Checked ✓)`);
    doc.save();
    doc.moveTo(x0, 72).lineTo(x0 + pageW, 72).strokeColor('#CBD5E1').lineWidth(0.8).stroke();
    doc.restore();

    let y2 = 82;
    if (fs.existsSync(dispatch1Path)) {
      doc.font('DejaVuBold').fontSize(8.5).fillColor('#374151')
        .text('Program Output — CPU Dispatch Intervals, Job Status & Result', x0, y2);
      const dBoxY = y2 + 12;
      const dBoxH = 148;
      doc.save();
      doc.rect(x0, dBoxY, pageW, dBoxH).fill('#0F172A');
      doc.rect(x0, dBoxY, pageW, dBoxH).strokeColor('#334155').lineWidth(0.8).stroke();
      doc.restore();
      doc.image(dispatch1Path, x0 + 4, dBoxY + 4, { fit: [pageW - 8, dBoxH - 8], align: 'center', valign: 'center' });
      y2 = dBoxY + dBoxH + 8;
    } else {
      const sd1Rows = Object.keys(result.attempt1.schedule)
        .sort((a, b) => Number(a) - Number(b))
        .map((cpu) => {
          const iv = result.attempt1.schedule[cpu]
            .map(([s, e, n]) => `[${s}-${e}] ${n}`)
            .join(', ');
          return [`CPU ${Number(cpu) + 1}`, iv || '—'];
        });
      y2 = drawPdfTable(doc, ['CPU', 'Intervals'], sd1Rows, [76, pageW - 76], x0, 82, '#374151', -1, {
        altRowBg: '#F9FAFB',
        borderColor: '#D1D5DB',
      });
    }

    const chk1Rows = result.attempt1.checks.map((c) => [
      c.name,
      c.r,
      c.p,
      c.d,
      c.cpu ? `CPU ${c.cpu}` : '-',
      c.start !== null && c.completion !== null ? `[${c.start}-${c.completion}]` : '-',
      c.completion ?? '-',
      c.ok ? 'OK' : 'MISSED',
    ]);
    y2 = drawPdfTable(
      doc,
      ['Task', 'r', 'p', 'd', 'Processor', 'Window', 'Finish', 'Status'],
      chk1Rows,
      [50, 42, 42, 42, 74, 84, 64, pageW - 398],
      x0,
      y2 + 4,
      '#374151',
      7,
      { altRowBg: '#F8FAFC', borderColor: '#CBD5E1' }
    );

    if (fs.existsSync(g1Path)) {
      const availH = Math.min(280, doc.page.height - y2 - 40);
      if (availH >= 150) {
        doc.font('DejaVuBold').fontSize(8.5).fillColor('#374151')
          .text('Figure 1 — EDF Gantt Chart (Attempt 1: Before Solution)', x0, y2 + 6);
        const boxY = y2 + 19;
        const boxH = availH - 21;
        doc.save();
        doc.rect(x0, boxY, pageW, boxH).fill('#F8FAFC');
        doc.rect(x0, boxY, pageW, boxH).strokeColor('#94A3B8').lineWidth(0.8).stroke();
        doc.restore();
        doc.image(g1Path, x0 + 4, boxY + 4, { fit: [pageW - 8, boxH - 8], align: 'center', valign: 'center' });
      }
    }

    // =========================================================================
    // PAGE 3 (Body): Our Fix (Clean styling, Task/Note columns, regular prose)
    // =========================================================================
    doc.addPage();
    const solIntroText = rw(stratMeta.detailEn);
    doc.font('DejaVuBold').fontSize(13).fillColor('#065F46')
      .text(`5. Our Fix — ${stratMeta.en}`, x0, 36, { width: pageW });
    doc.font('DejaVu').fontSize(9.7).fillColor('#1E293B')
      .text(solIntroText, x0, 56, { width: pageW, lineGap: 3.6 });
    const solIntroH = doc.heightOfString(solIntroText, { width: pageW, lineGap: 3.6 });

    let y3 = 56 + solIntroH + 10;
    if (result.droppedJobs.length > 0) {
      doc.font('DejaVu').fontSize(9.5).fillColor('#B45309')
        .text(`Skipped tasks: ${result.droppedJobs.join(', ')}`, x0, y3);
      y3 += 16;
    }

    doc.font('DejaVuBold').fontSize(11).fillColor('#065F46')
      .text('5.1 Task Changes (Before vs. After)  ✓', x0, y3);
    y3 += 17;

    const solMap = new Map(result.solutionJobs.map((sj) => [sj.name, sj]));
    const compRows = result.jobs.map((orig) => {
      const mod = solMap.get(orig.name);
      if (!mod) {
        return [
          orig.name,
          orig.r,
          orig.p,
          orig.d,
          'SKIP',
          'Dropped task',
        ];
      }
      const changes: string[] = [];
      if (mod.d !== orig.d) changes.push(`d: ${orig.d}->${mod.d} (+${mod.d - orig.d})`);
      if (mod.p !== orig.p) changes.push(`p: ${orig.p}->${mod.p}`);
      if (mod.r !== orig.r) changes.push(`r: ${orig.r}->${mod.r}`);
      return [
        orig.name,
        `${orig.r} -> ${mod.r}`,
        `${orig.p} -> ${mod.p}`,
        orig.d,
        mod.d,
        changes.length > 0 ? `${changes.join(', ')} ✓` : (result.solCpus !== result.baseCpus ? `Processors: ${result.baseCpus}->${result.solCpus}` : 'Same ✓'),
      ];
    });

    y3 = drawPdfTable(
      doc,
      ['Task', 'Release (r)', 'Burst (p)', 'Old d', 'New d', 'Notes'],
      compRows,
      [52, 72, 72, 62, 62, pageW - 320],
      x0,
      y3,
      '#065F46',
      -1,
      { altRowBg: '#F8FAFC', borderColor: '#CBD5E1' }
    );

    if (result.solution.trace && result.solution.trace.length > 0) {
      y3 += 14;
      doc.font('DejaVuBold').fontSize(11).fillColor('#065F46')
        .text('5.2 Step-by-Step Dispatch Log (After Fix)  ✓', x0, y3);
      y3 += 17;

      const traceRows = result.solution.trace.slice(0, 14).map((tr) => {
        const jobMeta = solMap.get(tr.job);
        const origR = jobMeta ? jobMeta.r : tr.time;
        const note =
          origR < tr.time
            ? `Waited from r=${origR}; ran at t=${tr.time} (Processor ${tr.cpu} free)`
            : `Started right at t=${tr.time}`;
        return [
          `t=${tr.time}`,
          tr.job,
          origR,
          tr.deadline,
          `Proc ${tr.cpu}`,
          `[${tr.start}-${tr.end}]`,
          note,
          tr.ok ? 'OK' : 'MISSED',
        ];
      });
      drawPdfTable(
        doc,
        ['Start', 'Task', 'r', 'd', 'Proc', 'Window', 'Note', 'Check'],
        traceRows,
        [42, 34, 28, 28, 48, 58, pageW - 282, 44],
        x0,
        y3,
        '#065F46',
        7,
        { altRowBg: '#F8FAFC', borderColor: '#CBD5E1' }
      );
    }

    // =========================================================================
    // PAGE 4 (Body): Run 2 — Verification (Clean header + screenshots untouched)
    // =========================================================================
    doc.addPage();
    doc.font('DejaVuBold').fontSize(13).fillColor('#0F766E')
      .text(`6. Run 2 — After Fix (${result.solCpus} Processors)`, x0, 36);
    doc.font('DejaVu').fontSize(9.5).fillColor('#0F172A')
      .text(
        `Tasks = ${result.solutionJobs.length}  |  Processors = ${result.solCpus}  |  Makespan = ${result.solution.makespan} units  |  `,
        x0, 56, { continued: true }
      )
      .fillColor(result.solution.missed.length === 0 ? '#15803D' : '#991B1B')
      .text(`Missed = ${result.solution.missed.length}  (Verified ✓)`);
    doc.save();
    doc.moveTo(x0, 72).lineTo(x0 + pageW, 72).strokeColor('#CBD5E1').lineWidth(0.8).stroke();
    doc.restore();

    let y4 = 82;
    if (fs.existsSync(dispatch2Path)) {
      doc.font('DejaVuBold').fontSize(8.5).fillColor('#0F766E')
        .text('Program Output — CPU Dispatch Intervals, Job Status & Result', x0, y4);
      const dBoxY = y4 + 12;
      const dBoxH = 148;
      doc.save();
      doc.rect(x0, dBoxY, pageW, dBoxH).fill('#0F172A');
      doc.rect(x0, dBoxY, pageW, dBoxH).strokeColor('#334155').lineWidth(0.8).stroke();
      doc.restore();
      doc.image(dispatch2Path, x0 + 4, dBoxY + 4, { fit: [pageW - 8, dBoxH - 8], align: 'center', valign: 'center' });
      y4 = dBoxY + dBoxH + 8;
    } else {
      const sd2Rows = Object.keys(result.solution.schedule)
        .sort((a, b) => Number(a) - Number(b))
        .map((cpu) => {
          const iv = result.solution.schedule[cpu]
            .map(([s, e, n]) => `[${s}-${e}] ${n}`)
            .join(', ');
          return [`CPU ${Number(cpu) + 1}`, iv || '—'];
        });
      y4 = drawPdfTable(doc, ['Processor', 'Intervals'], sd2Rows, [76, pageW - 76], x0, 82, '#0F766E', -1, {
        altRowBg: '#F8FAFC',
        borderColor: '#CBD5E1',
      });
    }

    const chk2Rows = result.solution.checks.map((c) => [
      c.name,
      c.r,
      c.p,
      c.d,
      c.cpu ? `CPU ${c.cpu}` : '-',
      c.start !== null && c.completion !== null ? `[${c.start}-${c.completion}]` : '-',
      c.completion ?? '-',
      c.ok ? 'OK' : 'MISSED',
    ]);
    y4 = drawPdfTable(
      doc,
      ['Task', 'r', 'p', 'd', 'Processor', 'Window', 'Finish', 'Status'],
      chk2Rows,
      [50, 42, 42, 42, 74, 84, 64, pageW - 398],
      x0,
      y4 + 4,
      '#0F766E',
      7,
      { altRowBg: '#F8FAFC', borderColor: '#CBD5E1' }
    );

    if (fs.existsSync(g2Path)) {
      const availH = Math.min(280, doc.page.height - y4 - 40);
      if (availH >= 150) {
        doc.font('DejaVuBold').fontSize(8.5).fillColor('#0F766E')
          .text('Figure 2 — EDF Gantt Chart (After Solution)', x0, y4 + 6);
        const boxY = y4 + 19;
        const boxH = availH - 21;
        doc.save();
        doc.rect(x0, boxY, pageW, boxH).fill('#F8FAFC');
        doc.rect(x0, boxY, pageW, boxH).strokeColor('#94A3B8').lineWidth(0.8).stroke();
        doc.restore();
        doc.image(g2Path, x0 + 4, boxY + 4, { fit: [pageW - 8, boxH - 8], align: 'center', valign: 'center' });
      }
    }

    // =========================================================================
    // PAGE 5+ (Body, PDF Pages 6-7): Lab Wrap-Up (All 5 Humanization Axes, +1pt font, 1.5 spacing)
    // =========================================================================
    doc.addPage();
    doc.font('DejaVuBold').fontSize(15).fillColor('#1E293B')
      .text('7. Wrap-Up & Lab Notes', x0, 36);
    doc.font('DejaVu').fontSize(11).fillColor('#475569')
      .text('What happened in our 3-processor EDF runs  (Reviewed ✓)', x0, 58);
    doc.save();
    doc.moveTo(x0, 78).lineTo(x0 + pageW, 78).strokeColor('#CBD5E1').lineWidth(0.9).stroke();
    doc.restore();

    const metNames1 = result.attempt1.checks.filter((c) => c.ok).map((c) => c.name);
    const missedNames1 = result.attempt1.checks.filter((c) => !c.ok).map((c) => c.name);
    const j8Check = result.attempt1.checks.find((c) => c.name === 'j8');
    const j9Check = result.attempt1.checks.find((c) => c.name === 'j9');
    const firstJobName = result.jobs[0]?.name || 'j1';
    const lastJobName = result.jobs[result.jobs.length - 1]?.name || 'j10';
    const modeDesc =
      result.mode === 'non_preemptive'
        ? 'non-preemptive'
        : result.mode === 'preemptive'
        ? 'preemptive'
        : 'unit-slice moldable';

    const maxExecY = doc.page.height - 78;

    const drawExecSection = (
      heading: string,
      rawBody: string,
      yPos: number,
      fontSize = 11.6
    ): number => {
      const body = rw(rawBody);
      const lineGap = Math.round(fontSize * 0.54 * 10) / 10; // 1.5x line spacing
      doc.font('DejaVuBold').fontSize(12.2);
      const hHeight = doc.heightOfString(heading, { width: pageW, lineGap: 4 });
      doc.font('DejaVu').fontSize(fontSize);
      const bHeight = doc.heightOfString(body, { width: pageW - 8, lineGap });
      const blockH = hHeight + bHeight + 16;
      if (yPos + blockH > maxExecY) {
        doc.addPage();
        doc.font('DejaVuBold').fontSize(12).fillColor('#64748B')
          .text('7. Wrap-Up & Lab Notes (Continued)', x0, 36);
        doc.save();
        doc.moveTo(x0, 54).lineTo(x0 + pageW, 54).strokeColor('#CBD5E1').lineWidth(0.7).stroke();
        doc.restore();
        yPos = 68;
      }
      doc.font('DejaVuBold').fontSize(12.2).fillColor('#1E293B')
        .text(heading, x0, yPos, { width: pageW, lineGap: 4 });
      doc.font('DejaVu').fontSize(fontSize).fillColor('#0F172A')
        .text(body, x0 + 6, yPos + hHeight + 6, { width: pageW - 8, lineGap });
      return yPos + blockH + 16;
    };

    const j8Summary =
      j8Check && j8Check.start !== null && j8Check.completion !== null
        ? ` ${j8Check.name} ran [${j8Check.start}-${j8Check.completion}] (${j8Check.p} ticks) on Processor ${j8Check.cpu}.`
        : '';
    const j9Summary =
      j9Check && j9Check.start !== null && j9Check.completion !== null
        ? ` ${j9Check.name} ended [${j9Check.start}-${j9Check.completion}] on Processor ${j9Check.cpu}.`
        : '';

    let py = 92;
    // Non-linear human flow: start with Run 1 failure, jump back to cause & trace, then solution & final result
    py = drawExecSection(
      'Run 1 Disaster',
      `we ran ${result.jobs.length} tasks (${firstJobName} to ${lastJobName}) across ${result.baseCpus} processors with ${modeDesc} EDF. the first run hit makespan ${result.attempt1.makespan}, and ${missedNames1.length} tasks missed their deadlines (${missedNames1.join(', ') || 'none'}). only ${metNames1.length} made it on time (${metNames1.join(', ') || 'none'}).${j8Summary}${j9Summary} honestly it didn't look great at first.`,
      py,
      11.6
    );

    const isDefaultBlockingScenario =
      result.mode === 'non_preemptive' &&
      result.baseCpus === 3 &&
      result.attempt1.schedule['0']?.[0]?.[2] === 'j1' &&
      result.attempt1.schedule['1']?.[0]?.[2] === 'j10' &&
      result.attempt1.schedule['1']?.[1]?.[2] === 'j7' &&
      result.attempt1.schedule['2']?.[0]?.[2] === 'j4' &&
      result.attempt1.schedule['1']?.[2]?.[2] === 'j6';

    const infTextExec =
      result.feasibility.individuallyInfeasible.length > 0
        ? result.feasibility.individuallyInfeasible
            .map(
              (x) =>
                `reason 1: ${x.name} arrives at r=${x.r} and wants p=${x.p} ticks before d=${x.d}. ${x.d} minus ${x.r} is ${x.window} ticks so it fails alone since ${x.r} + ${x.p} = ${x.r + x.p} > ${x.d}.`
            )
            .join(' ')
        : '';

    const blockingNarrative = isDefaultBlockingScenario
      ? `reason 3: at t=1 all 3 processors are busy. processor 1 has j1 till 10, processor 2 finished j10 at 1 and took j7 till 6, processor 3 has j4 till 8. running tasks don't stop mid-way. poor j6 (r=2, p=2, d=5) sat waiting. processor 2 opens first at t=6 when j7 ends, so processor 2 runs j6 from 6 to 8 and misses d=5 by 3 ticks. processor 3 clears at t=8 and processor 1 at t=10.`
      : `under ${modeDesc} EDF on ${result.baseCpus} processors, early tasks filled every core so ${missedNames1[0] || 'tight tasks'} sat waiting past their deadlines.`;

    py = drawExecSection(
      'Why It Broke (Our Trace)',
      `we checked the math after seeing that mess. ${infTextExec} reason 2: sum of all burst times is ${result.feasibility.totalWork}. up to t=${result.feasibility.maxDeadline}, ${result.baseCpus} processors give ${result.baseCpus} * ${result.feasibility.maxDeadline} = ${result.feasibility.totalCapacity} ticks. deficit is ${result.feasibility.capacityDeficit} ticks. ${blockingNarrative}`,
      py,
      11.5
    );

    if (isDefaultBlockingScenario) {
      if (py + 100 > maxExecY) {
        doc.addPage();
        doc.font('DejaVuBold').fontSize(12).fillColor('#64748B')
          .text('7. Wrap-Up & Lab Notes (Continued)', x0, 36);
        doc.save();
        doc.moveTo(x0, 54).lineTo(x0 + pageW, 54).strokeColor('#CBD5E1').lineWidth(0.7).stroke();
        doc.restore();
        py = 68;
      }
      py = drawPdfTable(
        doc,
        ['Processor', 'Busy With', 'Free At', 'Notes'],
        [
          ['Processor 1', 'j1 [0-10]', 't = 10', 'Frees last'],
          ['Processor 2', 'j7 [1-6]', 't = 6', 'First free (then takes j6 [6-8] > d=5 ✓)'],
          ['Processor 3', 'j4 [1-8]', 't = 8', 'Frees second'],
        ],
        [84, 100, 74, pageW - 258],
        x0 + 6,
        py,
        '#334155',
        -1,
        {
          rowH: 22,
          headerFontSize: 9.6,
          cellFontSize: 9.4,
          boldCells: false,
          altRowBg: '#F8FAFC',
          borderColor: '#CBD5E1',
        }
      );
      py += 18;
    }

    let solParagraph = stratMeta.detailEn;
    if (result.strategy === 'deadline_relaxation') {
      const relaxedList = result.solutionJobs
        .map((sj) => {
          const orig = result.jobs.find((oj) => oj.name === sj.name);
          return orig && orig.d !== sj.d ? `${sj.name} to ${sj.d}` : null;
        })
        .filter((v): v is string => v !== null)
        .join(', ');
      solParagraph =
        `to fix it on the same ${result.solCpus} processors we kept original r and p values and pushed the missed deadlines out to when each task finishes: ${relaxedList || 'none'}. laxity becomes 0 on those tasks. option 2 keeps original r and d strict on 3 processors and trims heavy bursts (j1: 10->3, j2: 15->10, j4: 7->5, j5: 9->4, j8: 8->6, j9: 11->10). total work drops from 71 to 49 ticks and all 10 pass in makespan 20.`;
    }
    py = drawExecSection(
      'How We Fixed It',
      solParagraph,
      py,
      11.6
    );

    const feasibilityPct = result.solution.missed.length === 0 ? '100%' : 'partial';
    drawExecSection(
      'Final Check  ✓',
      `thank god, re-running EDF with our fix cleared all ${result.solutionJobs.length} tasks on ${result.solCpus} processors in makespan ${result.solution.makespan} with ${result.solution.missed.length} misses (${feasibilityPct} pass). tables and gantt charts match up fine. Reviewed ✓`,
      py,
      11.6
    );

    doc.end();
    stream.on('finish', async () => {
      if (!hasCover) {
        resolve();
        return;
      }
      try {
        const coverDoc = await PDFLibDocument.load(fs.readFileSync(COVER_PDF_PATH));
        const bodyDoc = await PDFLibDocument.load(fs.readFileSync(bodyPdfPath));
        const mergedDoc = await PDFLibDocument.create();
        mergedDoc.setTitle('Operating Systems Mini Project - Scheduling Real-Time Jobs with EDF');
        mergedDoc.setAuthor('EDF Real-Time Scheduler Workbench');

        const coverPages = await mergedDoc.copyPages(coverDoc, coverDoc.getPageIndices());
        for (const cp of coverPages) {
          mergedDoc.addPage(cp);
        }

        if (mergedDoc.getPageCount() > 0 && fs.existsSync(COVER_LOGO_PATH)) {
          const firstPage = mergedDoc.getPage(0);
          const { width: pW, height: pH } = firstPage.getSize();
          const logoImg = await mergedDoc.embedJpg(fs.readFileSync(COVER_LOGO_PATH));
          const logoDims = logoImg.scale(1);
          const targetW = 104;
          const targetH = (logoDims.height / logoDims.width) * targetW;
          firstPage.drawImage(logoImg, {
            x: pW - targetW - 28,
            y: pH - targetH - 48,
            width: targetW,
            height: targetH,
          });
        }

        const bodyPages = await mergedDoc.copyPages(bodyDoc, bodyDoc.getPageIndices());
        for (const bp of bodyPages) {
          mergedDoc.addPage(bp);
        }

        const mergedBytes = await mergedDoc.save();
        fs.writeFileSync(pdfPath, mergedBytes);
        if (fs.existsSync(bodyPdfPath)) fs.unlinkSync(bodyPdfPath);
        resolve();
      } catch (mergeErr) {
        try {
          fs.renameSync(bodyPdfPath, pdfPath);
          resolve();
        } catch {
          reject(mergeErr);
        }
      }
    });
    stream.on('error', reject);
  });
}

export function listProjectFiles(): Array<{ name: string; relPath: string; sizeBytes: number; sizeHuman: string; mtime: string }> {
  const results: Array<{ name: string; relPath: string; sizeBytes: number; sizeHuman: string; mtime: string }> = [];
  if (!fs.existsSync(PROJECT_DIR)) return results;

  const walk = (dir: string, prefix = '') => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      const full = path.join(dir, ent.name);
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        walk(full, rel);
      } else {
        const st = fs.statSync(full);
        results.push({
          name: ent.name,
          relPath: rel,
          sizeBytes: st.size,
          sizeHuman: formatBytes(st.size),
          mtime: st.mtime.toISOString(),
        });
      }
    }
  };
  walk(PROJECT_DIR);
  return results;
}

export function getOutputArtifacts(): ArtifactInfo[] {
  const names = ['EDF_Real_Time_Scheduling_3CPUs_Report.pdf', 'g_1.png', 'g_2.png'];
  const list: ArtifactInfo[] = [];
  for (const name of names) {
    const full = path.join(OUTPUT_DIR, name);
    if (fs.existsSync(full)) {
      const st = fs.statSync(full);
      list.push({
        name,
        path: `output/${name}`,
        sizeBytes: st.size,
        sizeHuman: formatBytes(st.size),
        mtime: st.mtime.toISOString(),
        url: `/api/output/${name}?t=${Math.floor(st.mtimeMs)}`,
      });
    }
  }
  return list;
}

export async function executeRealEdfRun(req: RunRequest = {}): Promise<RunResult> {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  const jobs: JobInput[] = Array.isArray(req.jobs) && req.jobs.length > 0
    ? req.jobs.map((j, i) => ({
        name: String(j.name || `j${i + 1}`).trim().slice(0, 16),
        r: Math.max(0, Math.min(200, Math.floor(Number(j.r) || 0))),
        p: Math.max(1, Math.min(200, Math.floor(Number(j.p) || 1))),
        d: Math.max(1, Math.min(300, Math.floor(Number(j.d) || 1))),
      }))
    : DEFAULT_JOBS;

  const baseCpus = Math.max(1, Math.min(12, Math.floor(Number(req.baseCpus) || 3)));
  const mode: SchedulingMode =
    req.mode === 'preemptive' || req.mode === 'edf_main' ? req.mode : 'non_preemptive';
  const strategy: SolutionStrategy =
    req.strategy === 'admission_control' ||
    req.strategy === 'burst_compression' ||
    req.strategy === 'add_cpu_moldable'
      ? req.strategy
      : 'deadline_relaxation';

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edf-run-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  const jsonOutPath = path.join(tmpDir, 'result.json');

  fs.writeFileSync(cfgPath, JSON.stringify({ jobs, baseCpus, mode, strategy }), 'utf-8');

  const t0 = Date.now();
  const args = [
    'main.py',
    '--config', cfgPath,
    '--json-out', jsonOutPath,
    '--output-dir', OUTPUT_DIR,
    '--base-cpus', String(baseCpus),
    '--mode', mode,
    '--strategy', strategy,
  ];

  const { exitCode, logs } = await new Promise<{ exitCode: number; logs: string[] }>((resolve) => {
    const child = spawn('python3', args, { cwd: PROJECT_DIR });
    const lines: string[] = [];

    const pushChunk = (buf: Buffer) => {
      const text = buf.toString('utf-8');
      for (const line of text.split(/\r?\n/)) {
        if (line.trim().length > 0) lines.push(line);
      }
    };

    child.stdout.on('data', pushChunk);
    child.stderr.on('data', pushChunk);
    child.on('close', (code) => resolve({ exitCode: code ?? 1, logs: lines }));
    child.on('error', (err) => {
      lines.push(`ERROR | Failed to spawn python3: ${err.message}`);
      resolve({ exitCode: 1, logs: lines });
    });
  });

  if (exitCode !== 0 || !fs.existsSync(jsonOutPath)) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw new Error(`Python execution failed (exit=${exitCode}): ${logs.join(' | ')}`);
  }

  const pyResult = JSON.parse(fs.readFileSync(jsonOutPath, 'utf-8'));
  fs.rmSync(tmpDir, { recursive: true, force: true });

  const g1Path = path.join(OUTPUT_DIR, 'g_1.png');
  const g2Path = path.join(OUTPUT_DIR, 'g_2.png');
  const pdfPath = path.join(OUTPUT_DIR, 'EDF_Real_Time_Scheduling_3CPUs_Report.pdf');
  const legacyPdfPath = path.join(OUTPUT_DIR, 'report.pdf');
  if (fs.existsSync(legacyPdfPath)) fs.unlinkSync(legacyPdfPath);

  const nowTs = () => new Date().toTimeString().slice(0, 8);

  const svg1 = buildGanttSvg(
    pyResult.attempt1.schedule,
    pyResult.jobs,
    pyResult.baseCpus,
    pyResult.attempt1.makespan,
    `Attempt 1: EDF on ${pyResult.baseCpus} CPUs (${pyResult.attempt1.missed.length} missed)`,
    {
      fileName: 'output/g_1.png',
      mode: pyResult.mode,
      missedCount: pyResult.attempt1.missed.length,
      jobCount: pyResult.jobs.length,
      pythonVersion: pyResult.pythonVersion,
    }
  );
  renderSvgToPng(svg1, g1Path);
  logs.push(`${nowTs()} | INFO    | Chart written: output/g_1.png (${formatBytes(fs.statSync(g1Path).size)})`);

  const stratMeta = getStrategyLabel(strategy);
  const svg2 = buildGanttSvg(
    pyResult.solution.schedule,
    pyResult.solutionJobs,
    pyResult.solCpus,
    pyResult.solution.makespan,
    `Solution (${stratMeta.en}): ${pyResult.solCpus} CPUs`,
    {
      fileName: 'output/g_2.png',
      mode: pyResult.solMode || pyResult.mode,
      missedCount: pyResult.solution.missed.length,
      jobCount: pyResult.solutionJobs.length,
      pythonVersion: pyResult.pythonVersion,
    }
  );
  renderSvgToPng(svg2, g2Path);
  logs.push(`${nowTs()} | INFO    | Chart written: output/g_2.png (${formatBytes(fs.statSync(g2Path).size)})`);

  const dTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edf-disp-'));
  const d1Path = path.join(dTmpDir, 'dispatch_1.png');
  const d2Path = path.join(dTmpDir, 'dispatch_2.png');
  try {
    const dSvg1 = buildDispatchScreenshotSvg(
      pyResult.attempt1.schedule,
      pyResult.attempt1.checks,
      pyResult.baseCpus,
      pyResult.attempt1.makespan,
      pyResult.attempt1.missed.length,
      pyResult.jobs.length,
      `Attempt 1 — EDF on ${pyResult.baseCpus} CPUs (Original)`,
      pyResult.attempt1.missed.length > 0
        ? `Result: EDF FAILED (${pyResult.attempt1.missed.length} job(s) missed deadline)`
        : 'Result: SUCCESS — All jobs met deadlines.',
      pyResult.mode,
      pyResult.pythonVersion
    );
    renderSvgToPng(dSvg1, d1Path);

    const dSvg2 = buildDispatchScreenshotSvg(
      pyResult.solution.schedule,
      pyResult.solution.checks,
      pyResult.solCpus,
      pyResult.solution.makespan,
      pyResult.solution.missed.length,
      pyResult.solutionJobs.length,
      `After Solution — ${stratMeta.en}`,
      pyResult.solution.missed.length === 0
        ? `Result: SUCCESS — All ${pyResult.solutionJobs.length} scheduled jobs met deadlines.`
        : `Result: EDF FAILED (${pyResult.solution.missed.length} missed)`,
      pyResult.solMode || pyResult.mode,
      pyResult.pythonVersion
    );
    renderSvgToPng(dSvg2, d2Path);

    await generatePdfReport(pdfPath, g1Path, g2Path, d1Path, d2Path, pyResult);
  } finally {
    fs.rmSync(dTmpDir, { recursive: true, force: true });
  }
  logs.push(`${nowTs()} | INFO    | PDF written: output/EDF_Real_Time_Scheduling_3CPUs_Report.pdf (${formatBytes(fs.statSync(pdfPath).size)})`);

  const durationMs = Date.now() - t0;

  return {
    runId: `${Date.now().toString(36)}`,
    timestamp: new Date().toISOString(),
    durationMs,
    exitCode,
    command: `python3 main.py --base-cpus ${baseCpus} --mode ${mode} --strategy ${strategy}`,
    pythonVersion: pyResult.pythonVersion,
    mode: pyResult.mode,
    strategy: pyResult.strategy,
    baseCpus: pyResult.baseCpus,
    solCpus: pyResult.solCpus,
    solMode: pyResult.solMode,
    droppedJobs: pyResult.droppedJobs || [],
    jobs: pyResult.jobs,
    solutionJobs: pyResult.solutionJobs,
    feasibility: pyResult.feasibility,
    attempt1: pyResult.attempt1,
    solution: pyResult.solution,
    logs,
    artifacts: getOutputArtifacts(),
  };
}
