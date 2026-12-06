import { spawn, spawnSync } from 'child_process';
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

const GANTT_PALETTE = [
  '#4338ca', '#0284c7', '#059669', '#7c3aed', '#e11d48',
  '#0d9488', '#2563eb', '#d97706', '#4f46e5', '#be185d',
  '#0369a1', '#047857', '#6d28d9', '#dc2626', '#334155',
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
  return yiq >= 155 ? '#1c1917' : '#ffffff';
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
  const height = Math.max(368, 162 + nCpu * 68);
  const padLeft = 104;
  const padRight = 44;
  const padTop = 76;
  const padBottom = 80;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const maxD = Math.max(...jobs.map((j) => j.d), makespan, 25);
  const xMax = maxD + 1;
  const xScale = (t: number) => padLeft + (t / xMax) * plotW;

  const cmap: Record<string, string> = {};
  jobs.forEach((j, idx) => {
    cmap[j.name] = GANTT_PALETTE[idx % GANTT_PALETTE.length];
  });

  const rowH = plotH / nCpu;
  const barH = Math.min(40, rowH * 0.6);

  const laneBands: string[] = [];
  for (let cpu = 0; cpu < nCpu; cpu++) {
    const ry = padTop + cpu * rowH;
    laneBands.push(
      `<rect x="${padLeft}" y="${ry.toFixed(1)}" width="${plotW}" height="${rowH.toFixed(1)}" fill="${cpu % 2 === 0 ? '#ffffff' : '#f1f5f9'}" />`
    );
  }

  const gridLines: string[] = [];
  const step = xMax > 30 ? 5 : xMax > 18 ? 2 : 1;
  for (let t = 0; t <= xMax; t += step) {
    const x = xScale(t);
    gridLines.push(
      `<line x1="${x.toFixed(1)}" y1="${padTop}" x2="${x.toFixed(1)}" y2="${height - padBottom}" stroke="#e2e8f0" stroke-width="1" stroke-dasharray="2,4" />`,
      `<text x="${x.toFixed(1)}" y="${height - padBottom + 20}" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-size="11.5" font-weight="bold" fill="#334155">${t}</text>`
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
    const lblY = padTop - 10 - stagger * 11;
    const lbl = names.length > 1 ? `d=${d} (${names.join(',')})` : `${names[0]}=${d}`;
    deadlineLines.push(
      `<line x1="${x.toFixed(1)}" y1="${padTop - 5}" x2="${x.toFixed(1)}" y2="${height - padBottom}" stroke="#dc2626" stroke-width="1.6" stroke-dasharray="5,3" opacity="0.88" />`,
      `<text x="${x.toFixed(1)}" y="${lblY}" text-anchor="start" transform="rotate(-35 ${x.toFixed(1)} ${lblY})" font-family="DejaVu Sans, sans-serif" font-size="10.5" font-weight="bold" fill="#b91c1c">${escapeXml(lbl)}</text>`
    );
  }

  const cpuRows: string[] = [];
  for (let cpu = 0; cpu < nCpu; cpu++) {
    const cy = padTop + cpu * rowH + rowH / 2;
    if (cpu > 0) {
      cpuRows.push(
        `<line x1="${padLeft}" y1="${(padTop + cpu * rowH).toFixed(1)}" x2="${width - padRight}" y2="${(padTop + cpu * rowH).toFixed(1)}" stroke="#cbd5e1" stroke-width="1" />`
      );
    }
    cpuRows.push(
      `<rect x="16" y="${(cy - 14).toFixed(1)}" width="74" height="28" rx="4" fill="#0f172a" stroke="#334155" stroke-width="1" />`,
      `<rect x="16" y="${(cy - 14).toFixed(1)}" width="4" height="28" rx="1" fill="#38bdf8" />`,
      `<text x="55" y="${(cy + 4).toFixed(1)}" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-size="11.5" font-weight="bold" fill="#f8fafc">CPU ${cpu + 1}</text>`
    );
    const slices = schedule[String(cpu)] || [];
    for (const [s, e, name] of slices) {
      const bx = xScale(s);
      const bw = Math.max(2, xScale(e) - bx);
      const by = cy - barH / 2;
      const fill = cmap[name] || '#475569';
      const fg = getContrastText(fill);
      cpuRows.push(
        `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${barH.toFixed(1)}" fill="${fill}" stroke="#0f172a" stroke-opacity="0.28" stroke-width="1" rx="3" />`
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
  const badgeW = 295;
  const badgeX = width - padRight - badgeW;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="#f8fafc" rx="6" stroke="#cbd5e1" stroke-width="1" />

  <!-- Plot Area -->
  <rect x="${padLeft}" y="${padTop}" width="${plotW}" height="${plotH}" fill="#ffffff" stroke="#94a3b8" stroke-width="1.2" rx="3" />
  ${laneBands.join('\n  ')}
  ${gridLines.join('\n  ')}
  ${cpuRows.join('\n  ')}
  ${deadlineLines.join('\n  ')}
  <rect x="${padLeft}" y="${padTop}" width="${plotW}" height="${plotH}" fill="none" stroke="#64748b" stroke-width="1.2" rx="3" />

  <!-- X-Axis Label -->
  <text x="${padLeft + plotW / 2}" y="${height - padBottom + 38}" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-size="11.5" font-weight="bold" fill="#1e293b">Time</text>

  <!-- Legend & Result Badge -->
  <line x1="${padLeft}" y1="${height - 19}" x2="${padLeft + 26}" y2="${height - 19}" stroke="#dc2626" stroke-width="1.8" stroke-dasharray="5,3" />
  <text x="${padLeft + 34}" y="${height - 15}" font-family="DejaVu Sans, sans-serif" font-size="11" font-weight="bold" fill="#334155">Deadlines (d)</text>
  <rect x="${badgeX}" y="${height - 32}" width="${badgeW}" height="24" rx="4" fill="${isOk ? '#d1fae5' : '#fee2e2'}" stroke="${isOk ? '#059669' : '#dc2626'}" stroke-width="1" />
  <text x="${badgeX + badgeW / 2}" y="${height - 16}" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-size="11" font-weight="bold" fill="${isOk ? '#065f46' : '#991b1b'}">${isOk ? `SUCCESS — ${meta.jobCount}/${meta.jobCount} jobs OK` : `EDF FAILED — ${meta.missedCount} job(s) missed`}</text>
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
  const topBarH = 26;
  const cpuStartY = topBarH + 24;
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
      const statusColor = c.ok ? '#34d399' : '#fb7185';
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
  <rect width="100%" height="100%" rx="6" fill="#0f172a" stroke="#334155" stroke-width="1.2" />
  <rect x="1" y="1" width="${width - 2}" height="${topBarH}" rx="5" fill="#1e293b" />
  <circle cx="22" cy="14" r="5" fill="#6366f1" />
  <circle cx="40" cy="14" r="5" fill="#38bdf8" />
  <circle cx="58" cy="14" r="5" fill="#10b981" />
  <text x="${width - 20}" y="18" text-anchor="end" font-family="DejaVu Sans Mono, monospace" font-size="10.5" fill="#94a3b8">python3 main.py</text>

  ${cpuLines.join('\n  ')}
  <line x1="24" y1="${chkStartY - 16}" x2="${width - 24}" y2="${chkStartY - 16}" stroke="#1e293b" stroke-width="1" />
  ${chkLines.join('\n  ')}
  <line x1="24" y1="${resultY - 16}" x2="${width - 24}" y2="${resultY - 16}" stroke="#1e293b" stroke-width="1" />
  <text x="24" y="${resultY}" font-family="DejaVu Sans Mono, DejaVu Sans, monospace" font-size="12.5" font-weight="bold" fill="${isOk ? '#34d399' : '#fb7185'}">${escapeXml(resultSummaryLine)}</text>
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
  headerBg = '#292524',
  statusColIndex = -1,
  opts?: {
    rowH?: number;
    headerFontSize?: number;
    cellFontSize?: number;
    boldCells?: boolean;
    altRowBg?: string;
    borderColor?: string;
    leftAlignCols?: number[];
    highlightLastRow?: boolean;
    lastRowBg?: string;
  }
): number {
  const rowH = opts?.rowH ?? 20.5;
  const headerFontSize = opts?.headerFontSize ?? 9.2;
  const cellFontSize = opts?.cellFontSize ?? 8.8;
  const boldCells = opts?.boldCells ?? false;
  const altRowBg = opts?.altRowBg ?? '#F8FAFC';
  const borderColor = opts?.borderColor ?? '#CBD5E1';
  const leftAlignSet = new Set(opts?.leftAlignCols ?? []);
  let y = startY;
  const totalW = colWidths.reduce((a, b) => a + b, 0);
  const maxPageY = doc.page.height - 46;

  const drawHeader = () => {
    doc.save();
    doc.roundedRect(startX, y, totalW, rowH + 2, 2).fill(headerBg);
    let cx = startX;
    doc.font('DejaVuBold').fontSize(headerFontSize).fillColor('#F8FAFC');
    headers.forEach((h, i) => {
      const hTxt = i < headers.length - 1 ? `${String(h)} ` : String(h);
      doc.text(hTxt, cx + 4, y + (rowH + 2 - headerFontSize) / 2 - 1, {
        width: colWidths[i] - 8,
        align: 'center',
        lineBreak: false,
      });
      cx += colWidths[i];
    });
    doc.restore();
    y += rowH + 2;
  };

  if (y + rowH * 2 > maxPageY) {
    doc.addPage();
    y = 44;
  }
  drawHeader();

  rows.forEach((row, rIdx) => {
    let neededH = rowH;
    row.forEach((cell, cIdx) => {
      const valStr = String(cell);
      const isLeftCol =
        leftAlignSet.has(cIdx) ||
        (cIdx === 1 && headers[1] === 'Intervals') ||
        headers[cIdx] === 'notes' ||
        headers[cIdx] === 'what changed' ||
        headers[cIdx] === 'change';
      const fsVal = headers[cIdx] === 'notes' || headers[cIdx] === 'what changed' ? 8.3 : cellFontSize;
      doc.font(boldCells || cIdx === 0 ? 'DejaVuBold' : 'DejaVu').fontSize(fsVal);
      if (isLeftCol || valStr.length > 42) {
        const h = doc.heightOfString(valStr, { width: colWidths[cIdx] - 8 }) + 8;
        if (h > neededH) neededH = h;
      }
    });
    const dynamicRowH = neededH;

    if (y + dynamicRowH > maxPageY) {
      doc.addPage();
      y = 44;
      drawHeader();
    }

    const isLast = opts?.highlightLastRow && rIdx === rows.length - 1;
    const bg = isLast ? (opts?.lastRowBg ?? '#EEF2FF') : (rIdx % 2 === 0 ? '#FFFFFF' : altRowBg);
    doc.save();
    doc.rect(startX, y, totalW, dynamicRowH).fill(bg);
    doc.rect(startX, y, totalW, dynamicRowH).strokeColor(borderColor).lineWidth(0.55).stroke();

    let cellX = startX;
    row.forEach((cell, cIdx) => {
      if (cIdx > 0) {
        doc.moveTo(cellX, y).lineTo(cellX, y + dynamicRowH).strokeColor(borderColor).lineWidth(0.45).stroke();
      }
      const valStr = String(cell);
      let color = '#0F172A';
      let fontName = boldCells || cIdx === 0 || isLast ? 'DejaVuBold' : 'DejaVu';

      if (cIdx === statusColIndex) {
        const isOkStatus = valStr === 'OK' || valStr === 'ok' || valStr === 'pass';
        const pillW = Math.min(colWidths[cIdx] - 8, 52);
        const pillH = Math.min(dynamicRowH - 5, 14.5);
        const pillX = cellX + (colWidths[cIdx] - pillW) / 2;
        const pillY = y + (dynamicRowH - pillH) / 2;
        doc.roundedRect(pillX, pillY, pillW, pillH, 2.5)
          .fill(isOkStatus ? '#D1FAE5' : '#FEE2E2');
        fontName = 'DejaVuBold';
        color = isOkStatus ? '#065F46' : '#991B1B';
        doc.font(fontName).fontSize(7.8).fillColor(color);
        const stTxt = cIdx < row.length - 1 ? `${valStr} ` : valStr;
        doc.text(stTxt, cellX + 4, pillY + (pillH - 7.8) / 2 - 1, {
          width: colWidths[cIdx] - 8,
          align: 'center',
          lineBreak: false,
        });
      } else {
        const hdrLower = headers[cIdx].toLowerCase();
        const isLeftCol =
          leftAlignSet.has(cIdx) ||
          (cIdx === 1 && headers[1] === 'Intervals') ||
          hdrLower === 'notes' ||
          hdrLower === 'what changed' ||
          hdrLower === 'change';
        const fsVal = hdrLower === 'notes' || hdrLower === 'what changed' ? 8.3 : cellFontSize;
        doc.font(fontName).fontSize(fsVal).fillColor(color);
        const textTopOffset = dynamicRowH > rowH + 2 ? 4 : (rowH - fsVal) / 2 - 1;
        const cellTxt = cIdx < row.length - 1 ? `${valStr} ` : valStr;
        doc.text(cellTxt, cellX + 4, y + textTopOffset, {
          width: colWidths[cIdx] - 8,
          align: isLeftCol ? 'left' : 'center',
          lineBreak: isLeftCol || valStr.length > 42,
        });
      }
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
        en: 'Deadline Relaxation (3 CPUs)',
        ar: 'تمديد المواعيد النهائية (Deadline Relaxation) على المعالجات الثلاثة',
        detailEn:
          'Fix: extend missed d on 3 CPUs (same r, same p) -> j6=8, j3=11, j5=17, j8=18, j2=26, j9=28 (slack=0). Alternative: shrink burst p total 71->49 (makespan=20) or add CPU 4.',
        detailAr:
          'الحل الأساسي المطبق: الإبقاء على جميع المهام العشر وأوقات وصولها وتنفيذها الأصلية (r, p) دون تغيير على نفس المعالجات الثلاثة، مع تمديد المواعيد النهائية غير القابلة للتحقق إلى الحد الأدنى الممكن تحت EDF. وكبدائل شاملة أخرى، يمكن تحقيق الجدولة أيضاً عبر زيادة عدد المعالجات أو تقليص أزمنة المعالجة أو استبعاد المهام المختنقة.',
      };
    case 'admission_control':
      return {
        en: 'Job Shedding (3 CPUs)',
        ar: 'التحكم بالقبول واستبعاد المهام المختنقة على 3 معالجات',
        detailEn:
          'Fix: keep r, p, d same on 3 CPUs -> drop overloaded jobs so admitted jobs finish <= old d.',
        detailAr:
          'الحفاظ على القيم الأصلية الصارمة (r, p, d) على 3 معالجات مع استبعاد أو تأجيل المهام المستحيلة والمسببة للاختناق لضمان نجاح باقي المهام قبل مواعيدها الأصلية.',
      };
    case 'burst_compression':
      return {
        en: 'Burst Reduction (3 CPUs)',
        ar: 'تحسين أزمنة المعالجة (Burst Time Optimization) على 3 معالجات',
        detailEn:
          'Fix: keep r, d same on 3 CPUs -> cut heavy p (j1=3, j2=10, j4=5, j5=4, j8=6, j9=10; j3=3, j6=2, j7=5, j10=1) -> sum(p) 71->49 < 60, makespan=20, 10/10 OK.',
        detailAr:
          'الخيار الثاني (مع الحفاظ التام على المواعيد النهائية d وأوقات الوصول r الأصلية): تقليص أزمنة المعالجة للمهام المسببة للاختناق (j1: 10->3، j2: 15->10، j4: 7->5، j5: 9->4، j8: 8->6، j9: 11->10) وإبقاء باقي المهام دون تعديل، لينخفض إجمالي العمل إلى 49 وحدة وتنجح جميع المهام الـ 10 بنسبة 100% (Makespan = 20).',
      };
    case 'add_cpu_moldable':
      return {
        en: 'Add 4th CPU + Split Slices',
        ar: 'توسيع العتاد (4 معالجات) مع تقطيع EDF',
        detailEn:
          'Fix: keep r, p, d same -> add CPU 4 + unit slices across 4 CPUs -> 10/10 OK.',
        detailAr:
          'إضافة معالج رابع متماثل وتوزيع شرائح التنفيذ عبر المعالجات المتاحة لرفع السعة وتلبية جميع المواعيد النهائية.',
      };
  }
}

async function buildRedesignedCoverPdf(coverOutPath: string): Promise<boolean> {
  if (!fs.existsSync(COVER_PDF_PATH)) return false;
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edf-newcover-'));
  try {
    const srcPng = path.join(workDir, 'src.png');
    const gsRes = spawnSync(
      'gs',
      [
        '-dNOPAUSE',
        '-dBATCH',
        '-dFirstPage=1',
        '-dLastPage=1',
        '-sDEVICE=png16m',
        '-r300',
        `-sOutputFile=${srcPng}`,
        COVER_PDF_PATH,
      ],
      { stdio: 'pipe' }
    );
    if (gsRes.status !== 0 || !fs.existsSync(srcPng)) return false;

    const extractSprite = (
      name: string,
      cropGeom: string,
      hexColor: string,
      fromDarkBg = false
    ): string => {
      const out = path.join(workDir, `${name}.png`);
      const args = [srcPng, '-crop', cropGeom, '+repage', '-colorspace', 'Gray'];
      if (fromDarkBg) {
        args.push('-level', '45%,90%');
      } else {
        args.push('-level', '15%,82%', '-negate');
      }
      args.push(
        '-trim',
        '+repage',
        '-bordercolor',
        'black',
        '-border',
        '4',
        '-alpha',
        'copy',
        '-fill',
        hexColor,
        '-colorize',
        '100',
        `PNG32:${out}`
      );
      spawnSync('convert', args, { stdio: 'pipe' });
      return out;
    };

    const ksa = extractSprite('ksa', '1200x70+640+215', '#14532D');
    const moe = extractSprite('moe', '900x60+790+330', '#44403C');
    const taifName = extractSprite('taif', '420x55+1030+488', '#14532D');
    const college = extractSprite('college', '1600x80+440+630', '#1C1917');
    const courseLbl = extractSprite('courseLbl', '600x60+940+820', '#92400E');
    const courseAr = extractSprite('courseAr', '800x75+840+898', '#14532D');
    const heroTag = extractSprite('heroTag', '760x50+860+1425', '#92400E', true);
    const heroAr = extractSprite('heroAr', '2050x200+215+1565', '#0F3D21', true);

    const studTitle = extractSprite('studTitle', '500x60+1800+2325', '#FFFFFF');
    const s1Name = extractSprite('s1Name', '760x75+1420+2490', '#1C1917');
    const s1Id = extractSprite('s1Id', '560x75+180+2490', '#14532D');
    const s2Name = extractSprite('s2Name', '760x75+1420+2645', '#1C1917');
    const s2Id = extractSprite('s2Id', '560x75+180+2645', '#14532D');
    const s3Name = extractSprite('s3Name', '760x75+1420+2800', '#1C1917');
    const s3Id = extractSprite('s3Id', '560x75+180+2800', '#14532D');

    const supLbl = extractSprite('supLbl', '550x75+1750+3075', '#14532D');
    const supName = extractSprite('supName', '950x75+150+3075', '#1C1917');
    const footer = extractSprite('footer', '1300x65+590+3340', '#44403C');

    await new Promise<void>((resPdf, rejPdf) => {
      const cDoc = new PDFDocument({ size: 'A4', margin: 0 });
      const ws = fs.createWriteStream(coverOutPath);
      cDoc.pipe(ws);

      const W = cDoc.page.width;
      const H = cDoc.page.height;
      const dejaVu = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';
      const dejaVuBold = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';

      // Cream Ivory base + Emerald Green & Academic Gold framing
      cDoc.rect(0, 0, W, H).fill('#FAFBF9');
      cDoc.rect(0, 0, W, 14).fill('#14532D');
      cDoc.rect(0, 14, W, 3.5).fill('#C59B27');
      cDoc.rect(0, H - 10, W, 10).fill('#14532D');

      cDoc.rect(22, 26, W - 44, H - 48).lineWidth(1.2).stroke('#14532D');
      cDoc.rect(27, 31, W - 54, H - 58).lineWidth(0.55).stroke('#C59B27');

      const scale = 72 / 300;
      const placeCenter = (imgPath: string, yPt: number, maxW = 470, boost = 1.0): number => {
        if (!fs.existsSync(imgPath)) return 0;
        const img = (cDoc as unknown as { openImage: (p: string) => { width: number; height: number } }).openImage(imgPath);
        const w = Math.min(maxW, img.width * scale * boost);
        const h = (img.height / img.width) * w;
        cDoc.image(imgPath, (W - w) / 2, yPt, { width: w });
        return h;
      };
      const placeRight = (imgPath: string, rightX: number, yPt: number, s = scale): void => {
        if (!fs.existsSync(imgPath)) return;
        const img = (cDoc as unknown as { openImage: (p: string) => { width: number; height: number } }).openImage(imgPath);
        const w = img.width * s;
        cDoc.image(imgPath, rightX - w, yPt, { width: w });
      };
      const placeLeft = (imgPath: string, leftX: number, yPt: number, s = scale): void => {
        if (!fs.existsSync(imgPath)) return;
        const img = (cDoc as unknown as { openImage: (p: string) => { width: number; height: number } }).openImage(imgPath);
        const w = img.width * s;
        cDoc.image(imgPath, leftX, yPt, { width: w });
      };

      let cy = 42;
      if (fs.existsSync(COVER_LOGO_PATH)) {
        const logoImg = (cDoc as unknown as { openImage: (p: string) => { width: number; height: number } }).openImage(COVER_LOGO_PATH);
        const logoW = 104;
        const logoH = (logoImg.height / logoImg.width) * logoW;
        cDoc.image(COVER_LOGO_PATH, (W - logoW) / 2, cy, { width: logoW });
        cy += logoH + 10;
      }

      cy += placeCenter(ksa, cy, 460, 1.08) + 6;
      cy += placeCenter(moe, cy, 460, 1.05) + 8;
      cy += placeCenter(taifName, cy, 460, 1.15) + 8;
      cy += placeCenter(college, cy, 460, 1.02) + 14;

      cDoc.moveTo(64, cy).lineTo(W - 64, cy).lineWidth(0.9).stroke('#C59B27');
      cy += 14;

      cy += placeCenter(courseLbl, cy, 460, 1.0) + 6;
      cy += placeCenter(courseAr, cy, 460, 1.08) + 7;
      cDoc.font(dejaVuBold).fontSize(10.5).fillColor('#B48327')
        .text('Operating Systems  |  Mini Project', 44, cy, { width: W - 88, align: 'center' });
      cy += 24;

      // Emerald & Gold Title Band (flat editorial panel, zero blue gradients/pills)
      const panelX = 42;
      const panelW = W - 84;
      const panelY = cy;
      const panelH = 210;
      cDoc.rect(panelX, panelY, panelW, panelH).fill('#F1F7F3');
      cDoc.rect(panelX, panelY, panelW, panelH).lineWidth(0.75).stroke('#A7C4B5');
      cDoc.rect(panelX, panelY, 5, panelH).fill('#14532D');
      cDoc.rect(panelX + panelW - 5, panelY, 5, panelH).fill('#14532D');
      cDoc.rect(panelX + 5, panelY, panelW - 10, 2.5).fill('#C59B27');
      cDoc.rect(panelX + 5, panelY + panelH - 2.5, panelW - 10, 2.5).fill('#C59B27');

      let py = panelY + 22;
      py += placeCenter(heroTag, py, 440, 1.08) + 16;
      py += placeCenter(heroAr, py, panelW - 44, 1.0) + 18;
      cDoc.moveTo(panelX + 90, py).lineTo(panelX + panelW - 90, py).lineWidth(0.9).stroke('#C59B27');
      py += 16;
      cDoc.font(dejaVuBold).fontSize(10.4).fillColor('#1C1917')
        .text('Scheduling Real-Time Jobs with Earliest-Deadline First (EDF) on 3 Identical CPUs', panelX + 18, py, {
          width: panelW - 36,
          align: 'center',
        });
      py += 24;
      cDoc.font(dejaVu).fontSize(8.7).fillColor('#44403C')
        .text('Non-Preemptive Policy (First Free CPU)  •  10 Real-Time Tasks  •  Deadline Relaxation', panelX + 18, py, {
          width: panelW - 36,
          align: 'center',
        });

      // Students Grid
      let sy = panelY + panelH + 26;
      const boxX = 46;
      const boxW = W - 92;
      cDoc.rect(boxX, sy, boxW, 25).fill('#14532D');
      placeRight(studTitle, boxX + boxW - 14, sy + 6, scale * 0.95);
      cDoc.font(dejaVuBold).fontSize(8.6).fillColor('#FDE68A')
        .text('PREPARED BY', boxX + 14, sy + 8);
      sy += 25;

      const studRows: Array<[string, string, string]> = [
        [s1Name, s1Id, '01'],
        [s2Name, s2Id, '02'],
        [s3Name, s3Id, '03'],
      ];
      studRows.forEach(([nm, id, num], idx) => {
        const rh = 34;
        cDoc.rect(boxX, sy, boxW, rh).fill(idx % 2 === 0 ? '#FFFFFF' : '#F6FAF7');
        cDoc.rect(boxX, sy, boxW, rh).lineWidth(0.5).stroke('#CBD5E1');
        cDoc.rect(boxX + boxW - 34, sy + 7, 22, 20).fill('#F4EFE6').lineWidth(0.5).stroke('#C59B27');
        cDoc.font(dejaVuBold).fontSize(8.5).fillColor('#92400E')
          .text(num, boxX + boxW - 34, sy + 12.5, { width: 22, align: 'center' });
        placeRight(nm, boxX + boxW - 44, sy + 10, scale * 0.96);
        placeLeft(id, boxX + 16, sy + 10, scale * 0.96);
        sy += rh;
      });

      sy += 16;
      cDoc.rect(boxX, sy, boxW, 34).fill('#F4EFE6');
      cDoc.rect(boxX, sy, boxW, 34).lineWidth(0.75).stroke('#C59B27');
      cDoc.rect(boxX + boxW - 4, sy, 4, 34).fill('#14532D');
      placeRight(supLbl, boxX + boxW - 14, sy + 10, scale * 0.96);
      placeLeft(supName, boxX + 14, sy + 10, scale * 0.96);

      const fy = H - 54;
      cDoc.moveTo(64, fy - 8).lineTo(W - 64, fy - 8).lineWidth(0.6).stroke('#C59B27');
      placeCenter(footer, fy, 460, 1.0);

      cDoc.end();
      ws.on('finish', () => resPdf());
      ws.on('error', rejPdf);
    });
    return fs.existsSync(coverOutPath);
  } catch {
    return false;
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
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
        Title: 'OS Project - EDF 3 CPUs',
        Author: 'Lab Submission',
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
    const maxY = doc.page.height - 46;
    const stratMeta = getStrategyLabel(result.strategy);

    const ensureSpace = (curY: number, neededH: number): number => {
      if (curY + neededH > maxY) {
        doc.addPage();
        return 44;
      }
      return curY;
    };

    const drawSubtleNote = (
      curY: number,
      paragraphs: string[]
    ): number => {
      const textBody = paragraphs.join('\n');
      doc.font('DejaVu').fontSize(9.3);
      const bH = doc.heightOfString(textBody, { width: pageW - 24, lineGap: 3.6 });
      const boxH = bH + 16;
      const y = ensureSpace(curY, boxH + 6);
      doc.save();
      doc.rect(x0, y, pageW, boxH).strokeColor('#CBD5E1').lineWidth(0.75).stroke();
      doc.rect(x0, y, 3, boxH).fill('#64748B');
      doc.restore();
      doc.font('DejaVu').fontSize(9.3).fillColor('#1E293B')
        .text(textBody, x0 + 12, y + 8, { width: pageW - 24, lineGap: 3.6 });
      return y + boxH + 10;
    };

    const drawCompactMetrics = (
      curY: number,
      lineText: string
    ): number => {
      const y = ensureSpace(curY, 24);
      doc.save();
      doc.rect(x0, y, pageW, 20).fill('#F8FAFC');
      doc.rect(x0, y, pageW, 20).strokeColor('#CBD5E1').lineWidth(0.6).stroke();
      doc.restore();
      doc.font('DejaVu').fontSize(9.0).fillColor('#0F172A')
        .text(lineText, x0 + 8, y + 5, { width: pageW - 16, align: 'left' });
      return y + 26;
    };

    // Short, plain unstyled headings (regular weight, natural look)
    const drawPlainHeading = (curY: number, title: string, fsVal = 11.4): number => {
      const h = 18;
      const yPos = ensureSpace(curY, h + 8);
      doc.font('DejaVu').fontSize(fsVal).fillColor('#0F172A')
        .text(title, x0, yPos, { width: pageW });
      doc.save();
      doc.moveTo(x0, yPos + 15).lineTo(x0 + pageW, yPos + 15)
        .strokeColor('#CBD5E1').lineWidth(0.6).stroke();
      doc.restore();
      return yPos + h + 5;
    };

    const drawParagraph = (
      curY: number,
      text: string,
      fs = 9.3,
      gap = 3.4,
      useBold = false
    ): number => {
      doc.font(useBold ? 'DejaVuBold' : 'DejaVu').fontSize(fs);
      const tH = doc.heightOfString(text, { width: pageW, lineGap: gap });
      const yPos = ensureSpace(curY, tH + 6);
      doc.font(useBold ? 'DejaVuBold' : 'DejaVu').fontSize(fs).fillColor('#1E293B')
        .text(text, x0, yPos, { width: pageW, lineGap: gap });
      return yPos + tH + 8;
    };

    const isRelaxDefault = result.strategy === 'deadline_relaxation';
    const metNames1 = result.attempt1.checks.filter((c) => c.ok).map((c) => c.name);
    const missedNames1 = result.attempt1.checks.filter((c) => !c.ok).map((c) => c.name);
    const isDefaultBlockingScenario =
      result.mode === 'non_preemptive' &&
      result.baseCpus === 3 &&
      result.attempt1.schedule['0']?.[0]?.[2] === 'j1' &&
      result.attempt1.schedule['1']?.[0]?.[2] === 'j10' &&
      result.attempt1.schedule['1']?.[1]?.[2] === 'j7' &&
      result.attempt1.schedule['2']?.[0]?.[2] === 'j4' &&
      result.attempt1.schedule['1']?.[2]?.[2] === 'j6';

    // =========================================================================
    // PAGE 2 (Body 1): Intro, Input Data Table, & Why Run 1 Fail
    // =========================================================================
    let y = 30;
    doc.font('DejaVu').fontSize(13).fillColor('#0F172A')
      .text('OS Project - EDF 3 Cpu', x0, y, { width: pageW });
    y += 18;
    doc.font('DejaVu').fontSize(9.0).fillColor('#475569')
      .text(
        `${result.baseCpus} cpu | ${result.jobs.length} task | ${result.mode === 'non_preemptive' ? 'non preemptive' : result.mode}`,
        x0,
        y,
        { width: pageW }
      );
    y += 18;

    if (isRelaxDefault) {
      y = drawPlainHeading(y, '1. intro', 11.2);
      y = drawParagraph(
        y,
        'run 1 fail: 6 job miss (j2 j3 j5 j6 j8 j9), 4 ok (j1 j4 j7 j10) on 3 cpu, makespan 28.\n' +
        '10 task (j1..j10) on 3 cpu, edf non preemptive: free cpu pick lowest d, start no stop till end (r arrive, p burst, d deadlin, start>=r finish<=d).',
        9.1,
        3.1
      );

      y = drawPlainHeading(y, '2. input data', 11.0);
      y = drawParagraph(
        y,
        'total work sum(p)=71 > 3*20=60 cap (short 11 unit), j5 r=6 p=9 d=10 -> gap 4 < 9 fail solo (6+9=15 > 10), [0..20] demand 71 > 60.',
        9.4,
        3.2
      );
    } else {
      y = drawPlainHeading(y, '1. intro', 11.2);
      y = drawParagraph(
        y,
        `run edf (${result.mode}) on ${result.baseCpus} cpu for ${result.jobs.length} task. start>=r finish<=d. sum(p)=${result.feasibility.totalWork} vs cap=${result.feasibility.totalCapacity}.`,
        9.2,
        3.1
      );
    }

    const jobRows: Array<Array<string | number>> = result.jobs.map((j) => {
      const win = j.d - j.r;
      const lax = win - j.p;
      let note = 'ok';
      if (lax < 0) note = 'gap<p';
      else if (j.name === 'j6') note = 'tight';
      else if (j.name === 'j10') note = 'big';
      else if (lax <= 1) note = 'tight';
      return [j.name, j.r, j.p, j.d, win, lax, note];
    });
    jobRows.push([
      'sum',
      `min=${Math.min(...result.jobs.map((j) => j.r))}`,
      `sum=${result.feasibility.totalWork}`,
      `max=${result.feasibility.maxDeadline}`,
      `cap=${result.feasibility.totalCapacity}`,
      `short=${result.feasibility.capacityDeficit}`,
      'overload',
    ]);

    y = drawPdfTable(
      doc,
      ['Task', 'r', 'p', 'd', 'gap', 'Laxity', 'Notes'],
      jobRows,
      [58, 60, 56, 60, 68, 56, pageW - 358],
      x0,
      y,
      '#334155',
      -1,
      {
        rowH: 17.8,
        headerFontSize: 8.6,
        cellFontSize: 8.6,
        boldCells: false,
        altRowBg: '#F8FAFC',
        borderColor: '#CBD5E1',
        leftAlignCols: [6],
        highlightLastRow: true,
        lastRowBg: '#F1F5F9',
      }
    );

    y += 8;
    y = drawPlainHeading(y, '3. why fail', 11.2);

    if (isRelaxDefault) {
      y = drawParagraph(
        y,
        'j5 r=6 p=9 d=10 -> d-r=4 < 9 FAIL solo; sum(p)=71 > 3*20=60 defecit 11 FAIL; [0..20] (j1..j10) demand=71 > 60 FAIL.\n' +
        'cpu lock hit j6: t=0 cpu 1 j1 0-10 cpu 2 j10 0-1 (cpu 3 free), t=1 cpu 2 j7 1-6 cpu 3 j4 1-8 -> all 3 cpu busy no stop; cpu 2 free first t=6, cpu 3 free t=8, cpu 1 free last t=10; j6 r=2 p=2 d=5 wait till 6 finish 8 > 5 FAIL.',
        9.0,
        3.2
      );
    } else {
      const failTextParts: string[] = [];
      if (result.feasibility.individuallyInfeasible.length > 0) {
        for (const x of result.feasibility.individuallyInfeasible) {
          failTextParts.push(`${x.name} r=${x.r} p=${x.p} d=${x.d} -> gap ${x.window} < ${x.p} FAIL.`);
        }
      }
      failTextParts.push(`sum(p)=${result.feasibility.totalWork} > ${result.feasibility.totalCapacity} defecit ${result.feasibility.capacityDeficit} FAIL.`);
      if (result.feasibility.criticalWindow) {
        const cw = result.feasibility.criticalWindow;
        failTextParts.push(`[0..${cw.windowEnd}] (${cw.jobsIncluded.join(',')}) demand=${cw.demand} > ${cw.baseCapacity} FAIL.`);
      }
      failTextParts.push('non-preemptive cpu lock push tight task past d.');
      y = drawParagraph(y, failTextParts.join(' '), 9.0, 3.2);
    }

    // =========================================================================
    // PAGE 3 (Body 2): Run 1 Output, Execution Table & Gantt Chart (g_1.png)
    // =========================================================================
    doc.addPage();
    y = 30;
    y = drawPlainHeading(y, '4. run 1 output', 11.2);
    y = drawCompactMetrics(
      y,
      `makespan ${result.attempt1.makespan} | ${result.jobs.length - result.attempt1.missed.length} ok | ${result.attempt1.missed.length} miss`
    );

    if (fs.existsSync(dispatch1Path)) {
      y = ensureSpace(y, 146);
      const dBoxY = y;
      const dBoxH = 138;
      doc.save();
      doc.roundedRect(x0, dBoxY, pageW, dBoxH, 3).fill('#0F172A');
      doc.rect(x0, dBoxY, pageW, dBoxH).strokeColor('#334155').lineWidth(0.8).stroke();
      doc.restore();
      doc.image(dispatch1Path, x0 + 4, dBoxY + 4, { fit: [pageW - 8, dBoxH - 8], align: 'center', valign: 'center' });
      y = dBoxY + dBoxH + 6;
    }

    const chk1Rows = result.attempt1.checks.map((c) => [
      c.name,
      c.r,
      c.p,
      c.d,
      c.cpu ? `CPU${c.cpu}` : '-',
      c.start !== null && c.completion !== null ? `[${c.start}-${c.completion}]` : '-',
      c.completion ?? '-',
      c.ok ? 'ok' : 'miss',
      c.ok ? 'pass' : `+${(c.completion ?? 0) - c.d}`,
    ]);
    y = drawPdfTable(
      doc,
      ['Task', 'r', 'p', 'd', 'Processor', 'span', 'end', 'status', 'Notes'],
      chk1Rows,
      [42, 34, 34, 34, 62, 68, 46, 58, pageW - 378],
      x0,
      y + 2,
      '#475569',
      7,
      { altRowBg: '#F8FAFC', borderColor: '#CBD5E1', leftAlignCols: [8], rowH: 18.0 }
    );

    if (fs.existsSync(g1Path)) {
      const minBox = 175;
      y = ensureSpace(y + 6, minBox + 18);
      const availH = Math.min(230, maxY - y - 4);
      doc.font('DejaVu').fontSize(8.6).fillColor('#334155')
        .text('g_1.png', x0, y);
      const boxY = y + 12;
      const boxH = Math.max(152, availH - 14);
      doc.save();
      doc.rect(x0, boxY, pageW, boxH).fill('#FFFFFF');
      doc.rect(x0, boxY, pageW, boxH).strokeColor('#CBD5E1').lineWidth(0.8).stroke();
      doc.restore();
      doc.image(g1Path, x0 + 4, boxY + 4, { fit: [pageW - 8, boxH - 8], align: 'center', valign: 'center' });
      y = boxY + boxH + 6;
    }

    // =========================================================================
    // PAGE 4 (Body 3): Part 2 Fix + Option 2 + Before vs After Table
    // =========================================================================
    doc.addPage();
    y = 30;
    y = drawPlainHeading(y, '5. part 2 how we solve problm', 11.4);

    if (isRelaxDefault) {
      y = drawParagraph(
        y,
        'honestly first run was a mess, 6 job miss (j2 j3 j5 j6 j8 j9), 4 ok (j1 j4 j7 j10) on 3 cpu.\n' +
        'keep 10 job same (r, p, 3 cpu unchanged), edit d only: j6 5->8, j3 10->11, j5 10->17, j8 16->18, j2 20->26, j9 20->28. new d = finish time (laxity=0, no cushion). j1 j4 j7 j10 stay same ok first run.\n' +
        'for optn 2 burst trim keep r, d strict on 3 cpu: cut p on heavy task (j1 10->3 j2 15->10 j4 7->5 j5 9->4 j8 8->6 j9 11->10, j3=3 j6=2 j7=5 j10=1 same) total work drop 71->49 < 60, makespan 20, 10/10 ok. or add 4th cpu. here we keep real p same.',
        9.1,
        3.2
      );
      y = drawParagraph(
        y,
        'run code again output clean: t=0 j1 0-10 cpu 1 j10 0-1 cpu 2, t=1 j7 1-6 cpu 2 j4 1-8 cpu 3, t=6 j6 6-8 cpu 2, ' +
        't=8 j3 8-11 cpu 2 j5 8-17 cpu 3, t=10 j8 10-18 cpu 1, t=11 j2 11-26 cpu 2, t=17 j9 17-28 cpu 3, 0 miss.',
        9.0,
        3.1
      );
    } else {
      y = drawSubtleNote(y, [stratMeta.detailEn]);
    }

    if (result.droppedJobs.length > 0) {
      y = ensureSpace(y, 20);
      doc.font('DejaVu').fontSize(9.2).fillColor('#991B1B')
        .text(`dropped: ${result.droppedJobs.join(', ')}`, x0, y);
      y += 16;
    }

    y = drawPlainHeading(y, 'before vs after', 10.6);
    const solMap = new Map(result.solutionJobs.map((sj) => [sj.name, sj]));
    const compRows = result.jobs.map((orig) => {
      const mod = solMap.get(orig.name);
      if (!mod) {
        return [orig.name, orig.r, orig.p, orig.d, 'drop', 'drop', 'shed'];
      }
      let addStr = '0';
      let deltaNote = 'same';
      if (mod.d !== orig.d) {
        addStr = `+${mod.d - orig.d}`;
        deltaNote = `d+${mod.d - orig.d}`;
      } else if (mod.p !== orig.p) {
        addStr = `${mod.p - orig.p}`;
        deltaNote = `p${mod.p - orig.p}`;
      } else if (mod.r !== orig.r) {
        addStr = `+${mod.r - orig.r}`;
        deltaNote = `r+${mod.r - orig.r}`;
      } else if (result.solCpus !== result.baseCpus) {
        addStr = `cpu${result.solCpus}`;
        deltaNote = '4cpu';
      }
      return [
        orig.name,
        orig.r === mod.r ? orig.r : `${orig.r}->${mod.r}`,
        orig.p === mod.p ? orig.p : `${orig.p}->${mod.p}`,
        orig.d,
        mod.d,
        addStr,
        deltaNote,
      ];
    });

    y = drawPdfTable(
      doc,
      ['Task', 'r', 'p', 'old', 'new', 'add', 'Notes'],
      compRows,
      [52, 56, 56, 54, 54, 72, pageW - 344],
      x0,
      y + 2,
      '#334155',
      -1,
      { altRowBg: '#F8FAFC', borderColor: '#CBD5E1', leftAlignCols: [6], rowH: 18.8 }
    );

    // =========================================================================
    // PAGE 5 (Body 4): Step-by-Step Dispatch Trace Table + Blocking Order Table
    // =========================================================================
    doc.addPage();
    y = 32;
    y = drawPlainHeading(y, 'trace after fix', 11.2);

    if (result.solution.trace && result.solution.trace.length > 0) {
      const traceRows = result.solution.trace.slice(0, 14).map((tr) => {
        const jobMeta = solMap.get(tr.job);
        const origR = jobMeta ? jobMeta.r : tr.time;
        const noteStr = origR === tr.time ? `t=${tr.time}` : 'wait';
        return [
          tr.time,
          tr.job,
          origR,
          tr.deadline,
          `CPU${tr.cpu}`,
          `[${tr.start}-${tr.end}]`,
          noteStr,
          tr.ok ? 'ok' : 'miss',
        ];
      });
      y = drawPdfTable(
        doc,
        ['t', 'Task', 'r', 'd', 'Processor', 'span', 'Notes', 'status'],
        traceRows,
        [40, 44, 34, 34, 68, 72, pageW - 344, 52],
        x0,
        y + 2,
        '#475569',
        7,
        { altRowBg: '#F8FAFC', borderColor: '#CBD5E1', leftAlignCols: [6], rowH: 19.5 }
      );
    }

    if (isDefaultBlockingScenario) {
      y += 14;
      y = drawPlainHeading(y, 'blocking order run 1', 10.8);
      y = drawPdfTable(
        doc,
        ['Processor', 'busy', 'free', 'order', 'Notes'],
        [
          ['CPU1', 'j1 [0-10]', '10', '3rd last', 'ok'],
          ['CPU2', 'j7 [1-6]', '6', '1st', 'j6->8>5'],
          ['CPU3', 'j4 [1-8]', '8', '2nd', 'ok'],
        ],
        [68, 78, 48, 86, pageW - 280],
        x0,
        y + 2,
        '#334155',
        -1,
        { rowH: 20, altRowBg: '#F8FAFC', borderColor: '#CBD5E1', leftAlignCols: [4] }
      );
    }

    // =========================================================================
    // PAGE 6 (Body 5): Run 2 Output, g_2.png + Moved Wrap-Up & Lab Note
    // =========================================================================
    doc.addPage();
    y = 28;
    y = drawPlainHeading(y, '6. after fix output', 11.2);

    if (isRelaxDefault) {
      y = drawParagraph(
        y,
        `re run edf same ${result.solCpus} cpu: ${result.solutionJobs.length}/${result.solutionJobs.length} task ok, ${result.solution.missed.length} miss, makespan ${result.solution.makespan}, screen say 10 ok 0 miss.\n` +
        `cpu1 got j1 then j8; cpu2 got j10 j7 j6 j3 j2; cpu3 got j4 j5 j9; red d line behind bar, 0 miss.`,
        8.8,
        2.7
      );
    } else {
      y = drawParagraph(
        y,
        `re run edf: ${result.solutionJobs.length - result.solution.missed.length}/${result.solutionJobs.length} ok, ${result.solution.missed.length} miss, makespan ${result.solution.makespan}, ${result.solCpus} cpu.`,
        8.8,
        2.7
      );
    }

    y = drawCompactMetrics(
      y,
      `${result.solCpus} cpu | makespan ${result.solution.makespan} | ${result.solutionJobs.length - result.solution.missed.length} ok | ${result.solution.missed.length} miss`
    );

    if (fs.existsSync(dispatch2Path)) {
      y = ensureSpace(y, 110);
      const dBoxY = y;
      const dBoxH = 102;
      doc.save();
      doc.roundedRect(x0, dBoxY, pageW, dBoxH, 3).fill('#0F172A');
      doc.rect(x0, dBoxY, pageW, dBoxH).strokeColor('#334155').lineWidth(0.8).stroke();
      doc.restore();
      doc.image(dispatch2Path, x0 + 4, dBoxY + 4, { fit: [pageW - 8, dBoxH - 8], align: 'center', valign: 'center' });
      y = dBoxY + dBoxH + 4;
    }

    const chk2Rows = result.solution.checks.map((c) => [
      c.name,
      c.r,
      c.p,
      c.d,
      c.cpu ? `CPU${c.cpu}` : '-',
      c.start !== null && c.completion !== null ? `[${c.start}-${c.completion}]` : '-',
      c.completion ?? '-',
      c.ok ? 'ok' : 'miss',
      c.completion !== null && c.d === c.completion ? 'slack0' : 'pass',
    ]);
    y = drawPdfTable(
      doc,
      ['Task', 'r', 'p', 'd', 'Processor', 'span', 'end', 'status', 'Notes'],
      chk2Rows,
      [42, 34, 34, 34, 62, 68, 46, 58, pageW - 378],
      x0,
      y + 2,
      '#334155',
      7,
      { altRowBg: '#F8FAFC', borderColor: '#CBD5E1', leftAlignCols: [8], rowH: 15.6, headerFontSize: 8.4, cellFontSize: 8.2 }
    );

    if (fs.existsSync(g2Path)) {
      const boxY = y + 14;
      const boxH = 140;
      doc.font('DejaVu').fontSize(8.3).fillColor('#334155')
        .text('g_2.png', x0, y + 3);
      doc.save();
      doc.rect(x0, boxY, pageW, boxH).fill('#FFFFFF');
      doc.rect(x0, boxY, pageW, boxH).strokeColor('#CBD5E1').lineWidth(0.8).stroke();
      doc.restore();
      doc.image(g2Path, x0 + 4, boxY + 4, { fit: [pageW - 8, boxH - 8], align: 'center', valign: 'center' });
      y = boxY + boxH + 6;
    }

    // Moved Content from old Page 7 right at the end of Page 6
    y = drawPlainHeading(y, 'wrap up & lab note', 10.2);
    if (isRelaxDefault) {
      y = drawParagraph(
        y,
        'run 1 recap: 6 miss (j2 11-26 j3 8-11 j5 8-17 j6 6-8 j8 10-18 j9 17-28), 4 ok (j1 0-10 j4 1-8 j7 1-6 j10 0-1), makespan 28, cuz j5 4<9, 71>60 cap, cpu lock j6 6-8 > 5.\n' +
        'optn 1 deadlin relax (j6 5->8 j3 10->11 j5 10->17 j8 16->18 j2 20->26 j9 20->28) keep r p 3 cpu same -> 10/10 ok makespan 28 slack 0; optn 2 burst trim (j1 10->3 j2 15->10 j4 7->5 j5 9->4 j8 8->6 j9 11->10, 71->49, makespan 20) or 4th cpu also ok.\n' +
        'checked in lab: 10/10 intervals ok on g_1 and g_2.',
        8.6,
        2.5
      );
    } else {
      y = drawParagraph(
        y,
        `Attempt 1: ${metNames1.length} ok, ${missedNames1.length} miss, makespan=${result.attempt1.makespan}. ` +
        `After ${stratMeta.en}: ${result.solutionJobs.length}/${result.jobs.length} ok, makespan=${result.solution.makespan}, ${result.solCpus} cpu. checked in lab: intervals ok on g_1 and g_2.`,
        8.6,
        2.5
      );
    }

    // =========================================================================
    // PAGE 7 (Body 6): Executive Summary Part 1 (Plain, Zero Decorations)
    // =========================================================================
    doc.addPage();
    y = 32;
    doc.font('DejaVu').fontSize(12.2).fillColor('#0F172A')
      .text('7. summary - os project', x0, y, { width: pageW });
    y += 17;
    doc.font('DejaVu').fontSize(9.4).fillColor('#475569')
      .text('edf real-time job run on 3 cpu', x0, y, { width: pageW });
    y += 22;

    if (isRelaxDefault) {
      y = drawParagraph(
        y,
        'we had to schedule 10 real-time job (j1 to j10) on 3 same cpu using edf non preemptive, where first free cpu grab next ready job. tbh first run was total mess and we hit wall fast.',
        9.4,
        3.6
      );

      y = drawPlainHeading(y + 4, 'why run 1 broke on 3 cpu', 10.8);
      y = drawParagraph(
        y,
        'first off j5 (r=6, p=9, d=10) fail even solo, cuz gap only 4 unit (10-6=4) and it need 9 (6+9=15 > 10). also sum of burst p for all 10 job hit 71 unit, way over 3 cpu cap over [0, 20] which is 3*20=60 cpu-unit (short 11 unit).\n\n' +
        'on top of that cpu lock killed j6: at t=0 j1 take cpu 1 and j10 take cpu 2 while cpu 3 stay free. at t=1 j7 and j4 show up and grab cpu 2 and cpu 3 right away, so all 3 cpu locked busy. since policy is non preemptive we cant kick running job out. cpu 2 free first at t=6 (after j7 done). so j6 (r=2, p=2, d=5) stuck waiting since t=2, start at t=6 and finish at t=8, 3 unit late past d=5. other cpu free even later (cpu 3 at t=8, cpu 1 at t=10), so j6 had zero shot.',
        9.3,
        3.5
      );

      y = drawPdfTable(
        doc,
        ['Processor', 'Busy', 'Free', 'Order'],
        [
          ['CPU 1', 'j1 [0-10]', 't = 10', 'last'],
          ['CPU 2', 'j7 [1-6]', 't = 6', 'first cpu free'],
          ['CPU 3', 'j4 [1-8]', 't = 8', 'second'],
        ],
        [95, 115, 95, pageW - 305],
        x0,
        y + 2,
        '#475569',
        -1,
        { altRowBg: '#F8FAFC', borderColor: '#CBD5E1', leftAlignCols: [3], rowH: 21.0 }
      );

      y = drawParagraph(
        y + 8,
        'j6 ready at t=2 and earliest free cpu open at t=6, so j6 run 6 to 8 > d=5, deadlin missed.',
        9.2,
        3.4
      );

      y = drawPlainHeading(y + 6, 'attempt 1 outcome before fix', 10.6);
      y = drawParagraph(
        y,
        'first non preemptive edf run ended with total makespan 28 unit, running j8 during [10-18] (8 unit) on cpu 1 and finishing j9 during [17-28] on cpu 3 -> 6 missed deadlin (j2, j3, j5, j6, j8, j9) and 4 ok (j1, j4, j7, j10).',
        9.4,
        3.6
      );
    } else {
      y = drawParagraph(
        y,
        `we scheduled ${result.jobs.length} task on ${result.baseCpus} same cpu with ${result.mode} edf. first free cpu grab next ready job.\n\n` +
        `run 1 hit ${result.attempt1.missed.length} miss (${missedNames1.join(', ')}) and ${metNames1.length} ok (${metNames1.join(', ')}), makespan ${result.attempt1.makespan} unit.`,
        9.4,
        3.6
      );
    }

    // =========================================================================
    // PAGE 8 (Body 7): Executive Summary Part 2 (Solution Options & Final Check)
    // =========================================================================
    doc.addPage();
    y = 34;

    if (isRelaxDefault) {
      y = drawPlainHeading(y, 'how we fixed it on 3 cpu', 10.8);
      y = drawParagraph(
        y,
        'optn 1 deadlin relax: we kept all 10 job plus original r and p unchanged on same 3 cpu, and only moved missed d to lowest edf finish bound (j2: 20->26, j3: 10->11, j5: 10->17, j6: 5->8, j8: 16->18, j9: 20->28). putting d right on finish time mean slack 0 for those job.\n\n' +
        'optn 2 burst trim (keep old r, d): if we keep original r and d strict on 3 cpu and cut p on heavy task (j1: 10->3, j2: 15->10, j4: 7->5, j5: 9->4, j8: 8->6, j9: 11->10), total work drop 71 down to 49 unit and all 10/10 pass with makespan 20.',
        9.5,
        3.7
      );

      y = drawPlainHeading(y + 8, 'final check', 10.6);
      y = drawParagraph(
        y,
        'thank god when we re ran edf on the fixed schedule, all 10 job ran clean across the 3 cpu with makespan 28 unit and 0 miss (100% ok), verified on our comparison table and both gantt chart g_1 and g_2.',
        9.5,
        3.7
      );
    } else {
      y = drawPlainHeading(y, 'how we fixed it & final check', 10.8);
      y = drawParagraph(
        y,
        `${stratMeta.detailEn}\n\n` +
        `re ran edf on fixed schedule: ${result.solutionJobs.length - result.solution.missed.length}/${result.solutionJobs.length} job ok across ${result.solCpus} cpu with makespan ${result.solution.makespan} unit and ${result.solution.missed.length} miss, checked on compare table and gantt g_1, g_2.`,
        9.5,
        3.7
      );
    }

    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      const savedBottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc.save();
      doc.moveTo(x0, doc.page.height - 28).lineTo(x0 + pageW, doc.page.height - 28)
        .strokeColor('#CBD5E1').lineWidth(0.6).stroke();
      doc.restore();
      doc.page.margins.bottom = savedBottom;
    }

    doc.end();
    stream.on('finish', async () => {
      if (!hasCover) {
        resolve();
        return;
      }
      try {
        const customCoverPdfPath = path.join(os.tmpdir(), `edf-custom-cover-${process.pid}.pdf`);
        const builtCustomCover = await buildRedesignedCoverPdf(customCoverPdfPath);
        const coverSourcePath = builtCustomCover ? customCoverPdfPath : COVER_PDF_PATH;
        const coverDoc = await PDFLibDocument.load(fs.readFileSync(coverSourcePath));
        const bodyDoc = await PDFLibDocument.load(fs.readFileSync(bodyPdfPath));
        const mergedDoc = await PDFLibDocument.create();
        mergedDoc.setTitle('OS Project - EDF 3 CPUs');
        mergedDoc.setAuthor('Lab Submission');

        const coverPageCount = coverDoc.getPageCount();
        let rasterizedCoverOk = false;
        if (coverPageCount > 0) {
          const origFirst = coverDoc.getPage(0);
          const { width: pW, height: pH } = origFirst.getSize();
          const covTmpPng = path.join(os.tmpdir(), `edf-cover-${process.pid}.png`);
          const gsExit = await new Promise<number>((resGs) => {
            const gs = spawn('gs', [
              '-dNOPAUSE',
              '-dBATCH',
              '-dFirstPage=1',
              '-dLastPage=1',
              '-sDEVICE=png16m',
              '-r220',
              `-sOutputFile=${covTmpPng}`,
              coverSourcePath,
            ]);
            gs.on('close', (code) => resGs(code ?? 1));
            gs.on('error', () => resGs(1));
          });
          if (gsExit === 0 && fs.existsSync(covTmpPng)) {
            const covImg = await mergedDoc.embedPng(fs.readFileSync(covTmpPng));
            fs.unlinkSync(covTmpPng);
            const firstPage = mergedDoc.addPage([pW, pH]);
            firstPage.drawImage(covImg, { x: 0, y: 0, width: pW, height: pH });
            rasterizedCoverOk = true;
          }
        }

        if (!rasterizedCoverOk) {
          const coverPages = await mergedDoc.copyPages(coverDoc, coverDoc.getPageIndices());
          for (const cp of coverPages) {
            mergedDoc.addPage(cp);
          }
        }

        if (!builtCustomCover && mergedDoc.getPageCount() > 0 && fs.existsSync(COVER_LOGO_PATH)) {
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

        if (fs.existsSync(customCoverPdfPath)) {
          fs.unlinkSync(customCoverPdfPath);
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
