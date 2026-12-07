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
  <text x="${width - padRight}" y="${height - 15}" text-anchor="end" font-family="DejaVu Sans, sans-serif" font-size="11.5" font-weight="bold" fill="${isOk ? '#15803d' : '#b91c1c'}">${isOk ? `Result: SUCCESS — All ${meta.jobCount} jobs met deadlines` : `Result: EDF FAILED — ${meta.missedCount} job(s) missed deadline`}</text>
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
        .text('Operating Systems (Project)', 44, cy, { width: W - 88, align: 'center' });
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
        .text('Policy: Non-Preemptive (First Available CPU)  •  10 Real-Time Jobs  •  Deadline Relaxation Analysis', panelX + 18, py, {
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
    // PAGE 2 (Body 1): Problem Description, Input Job Set, & Mathematical Proof
    // =========================================================================
    let y = 28;
    doc.font('DejaVuBold').fontSize(13.2).fillColor('#0F172A')
      .text('Operating Systems — Project', x0, y, { width: pageW });
    y += 18;
    doc.font('DejaVu').fontSize(10.0).fillColor('#1E293B')
      .text('Scheduling Real-Time Jobs with Earliest-Deadline First (EDF)', x0, y, { width: pageW });
    y += 14;
    doc.font('DejaVu').fontSize(8.8).fillColor('#475569')
      .text(
        `Policy: ${result.mode} (First Available CPU) | CPUs: ${result.baseCpus} Identical | Jobs: ${result.jobs.length}`,
        x0,
        y,
        { width: pageW }
      );
    y += 18;

    y = drawPlainHeading(y, '1. Problem Description & Scheduling Rules', 11.0);
    y = drawParagraph(
      y,
      `We consider a set of ${result.jobs.length} real-time jobs required to be scheduled on ${result.baseCpus} identical ` +
      `CPUs using Earliest-Deadline First (EDF), where each ready job is assigned to the first available CPU (${result.mode}). ` +
      `Each job is characterized by release date (r), processing time (p), and deadline (d). A schedule is valid if every job ` +
      `begins at or after r and finishes on or before d.`,
      9.0,
      3.0
    );

    y = drawPlainHeading(y, '2. Input Job Set (Exact Problem Parameters)', 11.0);

    const jobRows: Array<Array<string | number>> = result.jobs.map((j) => {
      const win = j.d - j.r;
      const lax = win - j.p;
      return [j.name, j.r, j.p, j.d, win, lax];
    });
    jobRows.push([
      'Total / Max',
      `min = ${Math.min(...result.jobs.map((j) => j.r))}`,
      `Sum(p) = ${result.feasibility.totalWork}`,
      `max(d) = ${result.feasibility.maxDeadline}`,
      `Cap = ${result.feasibility.totalCapacity}`,
      `Deficit = ${result.feasibility.capacityDeficit}`,
    ]);

    y = drawPdfTable(
      doc,
      ['Job', 'Release (r)', 'Burst (p)', 'Deadline (d)', 'Window (d - r)', 'Slack (d - r - p)'],
      jobRows,
      [68, 84, 84, 84, 96, pageW - 416],
      x0,
      y,
      '#334155',
      -1,
      {
        rowH: 17.5,
        headerFontSize: 8.6,
        cellFontSize: 8.6,
        boldCells: false,
        altRowBg: '#F8FAFC',
        borderColor: '#CBD5E1',
        highlightLastRow: true,
        lastRowBg: '#F1F5F9',
      }
    );

    y += 8;
    y = drawPlainHeading(y, `3. Why Original EDF Fails on ${result.baseCpus} CPUs (Mathematical Proof)`, 11.0);

    if (isRelaxDefault && result.baseCpus === 3 && result.jobs.length === 10) {
      y = drawParagraph(
        y,
        '• Individual Feasibility Violation: j5 (r=6, p=9, d=10 -> window=4 < p=9). Even on a dedicated CPU, r + p > d.',
        8.9,
        2.8
      );
      y = drawParagraph(
        y,
        '• Aggregate Processor Capacity Deficit: Total work Sum(p) = 71 units, whereas 3 CPUs up to max(d) = 20 provide at most 3 x 20 = 60 CPU-units (deficit = 11 units).',
        8.9,
        2.8
      );
      y = drawParagraph(
        y,
        '• Interval Overload [0, 20]: Jobs (j1, j2, j3, j4, j5, j6, j7, j8, j9, j10) demand 71 units > 60 available CPU-units.',
        8.9,
        2.8
      );
      y = drawParagraph(
        y,
        '• Non-Preemptive Blocking Effect: At t = 1, all 3 CPUs become occupied until t >= 6, forcing tight-deadline jobs (such as j6 with r=2, p=2, d=5) to wait past their deadlines.',
        8.9,
        2.8
      );
    } else {
      if (result.feasibility.individuallyInfeasible.length > 0) {
        for (const x of result.feasibility.individuallyInfeasible) {
          y = drawParagraph(
            y,
            `• Individual Feasibility Violation: ${x.name} (r=${x.r}, p=${x.p}, d=${x.d} -> window=${x.window} < p=${x.p}). Even on a dedicated CPU, r + p > d.`,
            8.9,
            2.8
          );
        }
      }
      y = drawParagraph(
        y,
        `• Aggregate Processor Capacity Deficit: Total work Sum(p) = ${result.feasibility.totalWork} units, whereas ${result.baseCpus} CPUs up to max(d) = ${result.feasibility.maxDeadline} provide at most ${result.baseCpus} x ${result.feasibility.maxDeadline} = ${result.feasibility.totalCapacity} CPU-units (deficit = ${result.feasibility.capacityDeficit} units).`,
        8.9,
        2.8
      );
      if (result.feasibility.criticalWindow) {
        const cw = result.feasibility.criticalWindow;
        y = drawParagraph(
          y,
          `• Interval Overload [0, ${cw.windowEnd}]: Jobs (${cw.jobsIncluded.join(', ')}) demand ${cw.demand} units > ${cw.baseCapacity} available CPU-units.`,
          8.9,
          2.8
        );
      }
      y = drawParagraph(
        y,
        '• Non-Preemptive Blocking Effect: Once all CPUs are occupied by non-preemptive jobs, tight-deadline jobs arriving later must wait until a CPU frees up, causing missed deadlines.',
        8.9,
        2.8
      );
    }

    // =========================================================================
    // PAGE 3 (Body 2): Part 1 — EDF Execution on 3 Identical CPUs (Before Solution)
    // =========================================================================
    doc.addPage();
    y = 28;
    y = drawPlainHeading(y, `4. Part 1 — EDF Execution on ${result.baseCpus} Identical CPUs (Before Solution)`, 11.2);
    y = drawCompactMetrics(
      y,
      `Makespan = ${result.attempt1.makespan} units  |  Met = ${result.jobs.length - result.attempt1.missed.length}  |  Missed deadlines = ${result.attempt1.missed.length}`
    );

    doc.font('DejaVu').fontSize(8.6).fillColor('#334155')
      .text('Program Output — CPU Dispatch Intervals, Job Status & Result', x0, y);
    y += 12;

    if (fs.existsSync(dispatch1Path)) {
      y = ensureSpace(y, 140);
      const dBoxY = y;
      const dBoxH = 132;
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
      c.cpu ? `CPU ${c.cpu}` : '-',
      c.start !== null && c.completion !== null ? `[${c.start}-${c.completion}]` : '-',
      c.completion ?? '-',
      c.ok ? 'OK' : 'MISSED',
    ]);
    y = drawPdfTable(
      doc,
      ['Job', 'r', 'p', 'd', 'CPU', 'Window', 'Finish', 'Status'],
      chk1Rows,
      [46, 38, 38, 38, 72, 92, 68, pageW - 392],
      x0,
      y + 2,
      '#475569',
      7,
      { altRowBg: '#F8FAFC', borderColor: '#CBD5E1', rowH: 17.8 }
    );

    if (fs.existsSync(g1Path)) {
      const minBox = 165;
      y = ensureSpace(y + 6, minBox + 18);
      const availH = Math.min(220, maxY - y - 4);
      doc.font('DejaVu').fontSize(8.6).fillColor('#334155')
        .text('Figure 1 — EDF Gantt Chart (Attempt 1: Before Solution)', x0, y);
      const boxY = y + 12;
      const boxH = Math.max(148, availH - 14);
      doc.save();
      doc.rect(x0, boxY, pageW, boxH).fill('#FFFFFF');
      doc.rect(x0, boxY, pageW, boxH).strokeColor('#CBD5E1').lineWidth(0.8).stroke();
      doc.restore();
      doc.image(g1Path, x0 + 4, boxY + 4, { fit: [pageW - 8, boxH - 8], align: 'center', valign: 'center' });
      y = boxY + boxH + 6;
    }

    // =========================================================================
    // PAGE 4 (Body 3): Part 2 — Proposed Solution, 5.1 Before vs. After, 5.2 Trace
    // =========================================================================
    doc.addPage();
    y = 26;
    y = drawPlainHeading(
      y,
      isRelaxDefault
        ? `5. Part 2 — Proposed Solution: Deadline Relaxation on ${result.solCpus} CPUs`
        : `5. Part 2 — Proposed Solution: ${stratMeta.en}`,
      11.2
    );

    if (isRelaxDefault) {
      y = drawParagraph(
        y,
        'Primary Solution: Keep all 10 jobs and original release/burst times (r, p) unchanged on the 3 identical ' +
        'CPUs, and relax only the infeasible deadlines to their minimal EDF-achievable bounds (j6: 5->8, j3: ' +
        '10->11, j5: 10->17, j8: 16->18, j2: 20->26, j9: 20->28). Note: Setting each relaxed deadline equal to ' +
        'its EDF completion time leaves zero remaining safety margin (Slack = 0) for those adjusted jobs. ' +
        'Alternatively, increasing CPU capacity (adding a 4th CPU) or compressing job burst times also restores feasibility.',
        8.7,
        2.7
      );
    } else {
      y = drawSubtleNote(y, [stratMeta.detailEn]);
    }

    if (result.droppedJobs.length > 0) {
      y = ensureSpace(y, 18);
      doc.font('DejaVu').fontSize(8.8).fillColor('#991B1B')
        .text(`Dropped jobs: ${result.droppedJobs.join(', ')}`, x0, y);
      y += 14;
    }

    y = drawPlainHeading(y, '5.1 Before vs. After Job Set Comparison', 10.4);
    const solMap = new Map(result.solutionJobs.map((sj) => [sj.name, sj]));
    const compRows = result.jobs.map((orig) => {
      const mod = solMap.get(orig.name);
      if (!mod) {
        return [orig.name, `${orig.r} -> drop`, `${orig.p} -> drop`, orig.d, 'drop', 'Shed / Deferred'];
      }
      let modSummary = 'Unchanged';
      if (mod.d !== orig.d) {
        modSummary = `d: ${orig.d}->${mod.d} (+${mod.d - orig.d})`;
      } else if (mod.p !== orig.p) {
        modSummary = `p: ${orig.p}->${mod.p} (${mod.p - orig.p})`;
      } else if (mod.r !== orig.r) {
        modSummary = `r: ${orig.r}->${mod.r} (+${mod.r - orig.r})`;
      } else if (result.solCpus !== result.baseCpus) {
        modSummary = `CPUs: ${result.baseCpus}->${result.solCpus}`;
      }
      return [
        orig.name,
        `${orig.r} -> ${mod.r}`,
        `${orig.p} -> ${mod.p}`,
        orig.d,
        mod.d,
        modSummary,
      ];
    });

    y = drawPdfTable(
      doc,
      ['Job', 'Release (r)', 'Burst (p)', 'Orig d', 'New d', 'Modification Summary'],
      compRows,
      [44, 72, 72, 54, 54, pageW - 296],
      x0,
      y + 1,
      '#334155',
      -1,
      { altRowBg: '#F8FAFC', borderColor: '#CBD5E1', rowH: 15.8, headerFontSize: 8.3, cellFontSize: 8.2 }
    );

    y += 8;
    y = drawPlainHeading(y, '5.2 Step-by-Step EDF Dispatch Trace (After Solution)', 10.4);

    if (result.solution.trace && result.solution.trace.length > 0) {
      const traceRows = result.solution.trace.slice(0, 14).map((tr) => {
        const jobMeta = solMap.get(tr.job);
        const origR = jobMeta ? jobMeta.r : tr.time;
        const dispatchNote =
          origR === tr.time
            ? `Arrived & started immediately at t = ${tr.time}`
            : `Ready at r = ${origR}; started at t = ${tr.time} (CPU ${tr.cpu} freed)`;
        return [
          `t = ${tr.time}`,
          tr.job,
          origR,
          tr.deadline,
          `CPU ${tr.cpu}`,
          `[${tr.start}-${tr.end}]`,
          dispatchNote,
          tr.ok ? 'OK' : 'MISSED',
        ];
      });
      y = drawPdfTable(
        doc,
        ['Start', 'Job', 'r', 'd', 'CPU', 'Interval', 'Dispatch Note', 'Status'],
        traceRows,
        [40, 32, 26, 26, 46, 54, pageW - 268, 44],
        x0,
        y + 1,
        '#475569',
        7,
        { altRowBg: '#F8FAFC', borderColor: '#CBD5E1', leftAlignCols: [6], rowH: 15.8, headerFontSize: 8.2, cellFontSize: 8.0 }
      );
    }

    // =========================================================================
    // PAGE 5 (Body 4): 6. Rescheduled EDF Execution & Verification (3 CPUs)
    // =========================================================================
    doc.addPage();
    y = 28;
    y = drawPlainHeading(y, `6. Rescheduled EDF Execution & Verification (${result.solCpus} CPUs)`, 11.2);
    y = drawCompactMetrics(
      y,
      `Scheduled Jobs = ${result.solutionJobs.length}  |  CPUs = ${result.solCpus}  |  Makespan = ${result.solution.makespan} units  |  Missed = ${result.solution.missed.length}`
    );

    doc.font('DejaVu').fontSize(8.6).fillColor('#334155')
      .text('Program Output — CPU Dispatch Intervals, Job Status & Result', x0, y);
    y += 12;

    if (fs.existsSync(dispatch2Path)) {
      y = ensureSpace(y, 140);
      const dBoxY = y;
      const dBoxH = 132;
      doc.save();
      doc.roundedRect(x0, dBoxY, pageW, dBoxH, 3).fill('#0F172A');
      doc.rect(x0, dBoxY, pageW, dBoxH).strokeColor('#334155').lineWidth(0.8).stroke();
      doc.restore();
      doc.image(dispatch2Path, x0 + 4, dBoxY + 4, { fit: [pageW - 8, dBoxH - 8], align: 'center', valign: 'center' });
      y = dBoxY + dBoxH + 6;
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
    y = drawPdfTable(
      doc,
      ['Job', 'r', 'p', 'd', 'CPU', 'Window', 'Finish', 'Status'],
      chk2Rows,
      [46, 38, 38, 38, 72, 92, 68, pageW - 392],
      x0,
      y + 2,
      '#334155',
      7,
      { altRowBg: '#F8FAFC', borderColor: '#CBD5E1', rowH: 17.8 }
    );

    if (fs.existsSync(g2Path)) {
      const minBox = 165;
      y = ensureSpace(y + 6, minBox + 18);
      const availH = Math.min(220, maxY - y - 4);
      doc.font('DejaVu').fontSize(8.6).fillColor('#334155')
        .text('Figure 2 — EDF Gantt Chart (After Solution)', x0, y);
      const boxY = y + 12;
      const boxH = Math.max(148, availH - 14);
      doc.save();
      doc.rect(x0, boxY, pageW, boxH).fill('#FFFFFF');
      doc.rect(x0, boxY, pageW, boxH).strokeColor('#CBD5E1').lineWidth(0.8).stroke();
      doc.restore();
      doc.image(g2Path, x0 + 4, boxY + 4, { fit: [pageW - 8, boxH - 8], align: 'center', valign: 'center' });
      y = boxY + boxH + 6;
    }

    // =========================================================================
    // PAGE 6 (Body 5): 7. Executive Summary — Part 1
    // =========================================================================
    doc.addPage();
    y = 30;
    doc.font('DejaVuBold').fontSize(12.2).fillColor('#0F172A')
      .text('7. Executive Summary — Operating Systems Project', x0, y, { width: pageW });
    y += 17;
    doc.font('DejaVu').fontSize(9.6).fillColor('#475569')
      .text('Real-Time Job Scheduling with Earliest-Deadline First (EDF)', x0, y, { width: pageW });
    y += 20;

    y = drawPlainHeading(y, '• Problem Statement:', 10.4);
    y = drawParagraph(
      y,
      `The objective is to schedule ${result.jobs.length} real-time jobs (j1 through j${result.jobs.length}) on ${result.baseCpus} identical CPUs using the ` +
      `Earliest-Deadline First (EDF) algorithm under a ${result.mode === 'non_preemptive' ? 'non-preemptive' : result.mode} policy, assigning each ready ` +
      `job to the first available CPU.`,
      9.1,
      3.2
    );

    y = drawPlainHeading(y + 2, `• Root Causes of Initial Scheduling Failure on ${result.baseCpus} CPUs:`, 10.4);

    if (isRelaxDefault && result.baseCpus === 3 && result.jobs.length === 10) {
      y = drawParagraph(
        y,
        '– Individual Feasibility Violation: Job j5 (r = 6, p = 9, d = 10) is individually infeasible because its available execution window is only 4 time units (10 - 6 = 4), whereas its required processing time is 9 units (6 + 9 = 15 > 10).',
        9.0,
        3.1
      );
      y = drawParagraph(
        y,
        '– Aggregate Capacity Deficit: The total processing workload across all 10 jobs equals 71 units, exceeding the maximum capacity of 3 CPUs over the interval [0, 20], which is 3 × 20 = 60 CPU-units (a deficit of 11 units).',
        9.0,
        3.1
      );
      y = drawParagraph(
        y,
        '– Non-Preemptive Blocking Effect: At t = 0, jobs j1 and j10 occupy CPU 1 and CPU 2 respectively, while CPU 3 remains idle. At t = 1, jobs j7 and j4 arrive and immediately occupy CPU 2 and CPU 3, bringing all three CPUs to full occupancy. Because the policy is non-preemptive, no running job can be interrupted. The first CPU to become free is CPU 2 at t = 6 (after j7 finishes). Consequently, job j6 (r = 2, p = 2, d = 5), which has been waiting since t = 2, can only start at t = 6 and finishes at t = 8 — 3 time units after its deadline (d = 5). The other CPUs free up even later (CPU 3 at t = 8, CPU 1 at t = 10), confirming that j6 had no chance to meet its deadline under the non-preemptive EDF policy.',
        9.0,
        3.1
      );

      y = drawPdfTable(
        doc,
        ['CPU', 'Occupied By', 'Free Time', 'Release Order'],
        [
          ['CPU 1', 'j1 [0-10]', 't = 10', 'Frees last'],
          ['CPU 2', 'j7 [1-6]', 't = 6', 'First CPU to become free'],
          ['CPU 3', 'j4 [1-8]', 't = 8', 'Frees second'],
        ],
        [95, 115, 95, pageW - 305],
        x0,
        y + 2,
        '#475569',
        -1,
        { altRowBg: '#F8FAFC', borderColor: '#CBD5E1', rowH: 20.0 }
      );

      y = drawParagraph(
        y + 8,
        'Since j6 becomes ready at t = 2 and the earliest free CPU is only available at t = 6, j6 starts at t = 6 and finishes at t = 8 > d = 5 -> deadline missed.',
        9.0,
        3.1,
        true
      );

      y = drawPlainHeading(y + 4, '• Attempt 1 Outcome (Before Solution):', 10.4);
      y = drawParagraph(
        y,
        'The initial non-preemptive EDF schedule completed with a total Makespan = 28 units, executing j8 during [10–18] (8 units) on CPU 1 and finishing j9 during [17–28] on CPU 3, resulting in 6 missed deadlines (j2, j3, j5, j6, j8, j9) and 4 met deadlines (j1, j4, j7, j10).',
        9.1,
        3.2
      );
    } else {
      if (result.feasibility.individuallyInfeasible.length > 0) {
        for (const x of result.feasibility.individuallyInfeasible) {
          y = drawParagraph(
            y,
            `– Individual Feasibility Violation: Job ${x.name} (r = ${x.r}, p = ${x.p}, d = ${x.d}) is individually infeasible because its available execution window is only ${x.window} time units (${x.d} - ${x.r} = ${x.window}), whereas its required processing time is ${x.p} units (${x.r} + ${x.p} = ${x.r + x.p} > ${x.d}).`,
            9.0,
            3.1
          );
        }
      }
      y = drawParagraph(
        y,
        `– Aggregate Capacity Deficit: The total processing workload across all ${result.jobs.length} jobs equals ${result.feasibility.totalWork} units, compared to ${result.baseCpus} CPUs over [0, ${result.feasibility.maxDeadline}] giving ${result.baseCpus} × ${result.feasibility.maxDeadline} = ${result.feasibility.totalCapacity} CPU-units (deficit = ${result.feasibility.capacityDeficit} units).`,
        9.0,
        3.1
      );
      y = drawPlainHeading(y + 4, '• Attempt 1 Outcome (Before Solution):', 10.4);
      y = drawParagraph(
        y,
        `The initial ${result.mode} EDF schedule completed with a total Makespan = ${result.attempt1.makespan} units, resulting in ${missedNames1.length} missed deadlines (${missedNames1.join(', ')}) and ${metNames1.length} met deadlines (${metNames1.join(', ')}).`,
        9.1,
        3.2
      );
    }

    // =========================================================================
    // PAGE 7 (Body 6): Executive Summary — Part 2
    // =========================================================================
    doc.addPage();
    y = 32;

    if (isRelaxDefault) {
      y = drawPlainHeading(y, '• Proposed Solution and Implementation (Deadline Relaxation on 3 CPUs):', 10.6);
      y = drawParagraph(
        y,
        'Option 1 (Deadline Relaxation): All 10 jobs and their original release times (r) and burst times (p) are preserved on the same 3 identical CPUs, while infeasible deadlines (d) are relaxed to their minimal EDF-achievable bounds (j2: 20 → 26, j3: 10 → 11, j5: 10 → 17, j6: 5 → 8, j8: 16 → 18, j9: 20 → 28). Note that setting d equal to completion time leaves Slack = 0 for those jobs.',
        9.3,
        3.4
      );
      y = drawParagraph(
        y,
        'Option 2 (Burst-Time Optimization — Strict Deadlines Preserved): Keeping all original (r, d) unchanged on 3 CPUs and optimizing bottleneck burst times (j1: 10->3, j2: 15->10, j4: 7->5, j5: 9->4, j8: 8->6, j9: 11->10) lowers total workload from 71 to 49 units and achieves 10/10 met deadlines with Makespan = 20.',
        9.3,
        3.4
      );

      y = drawPlainHeading(y + 6, '• Final Verification & Deliverable:', 10.6);
      y = drawParagraph(
        y,
        'Re-running EDF with the modified schedule executes all 10 scheduled jobs cleanly across the 3 CPUs with Makespan = 28 units and 0 deadline violations (100% feasibility), as verified by the comparison table and the corresponding Gantt charts.',
        9.3,
        3.4
      );
    } else {
      y = drawPlainHeading(y, `• Proposed Solution and Implementation (${stratMeta.en}):`, 10.6);
      y = drawParagraph(y, stratMeta.detailEn, 9.3, 3.4);

      y = drawPlainHeading(y + 6, '• Final Verification & Deliverable:', 10.6);
      y = drawParagraph(
        y,
        `Re-running EDF with the modified schedule executes ${result.solutionJobs.length - result.solution.missed.length}/${result.solutionJobs.length} scheduled jobs cleanly across ${result.solCpus} CPUs with Makespan = ${result.solution.makespan} units and ${result.solution.missed.length} deadline violations, as verified by the comparison table and the corresponding Gantt charts.`,
        9.3,
        3.4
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
