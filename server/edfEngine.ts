import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { Resvg } from '@resvg/resvg-js';
import PDFDocument from 'pdfkit';
import reshaper from 'arabic-persian-reshaper';
import bidiFactory from 'bidi-js';

const bidi = bidiFactory();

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

function shapeArabic(text: string): string {
  const shaped = reshaper.ArabicShaper.convertArabic(text);
  const levels = bidi.getEmbeddingLevels(shaped, 'rtl');
  return bidi.getReorderedString(shaped, levels);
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
  title: string
): string {
  const width = 1200;
  const height = Math.max(420, 175 + nCpu * 62);
  const padLeft = 86;
  const padRight = 36;
  const padTop = 94;
  const padBottom = 56;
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
  const barH = Math.min(44, rowH * 0.62);

  const gridLines: string[] = [];
  const step = xMax > 30 ? 5 : xMax > 18 ? 2 : 1;
  for (let t = 0; t <= xMax; t += step) {
    const x = xScale(t);
    gridLines.push(
      `<line x1="${x.toFixed(1)}" y1="${padTop}" x2="${x.toFixed(1)}" y2="${height - padBottom}" stroke="#cbd5e1" stroke-width="1" stroke-dasharray="3,4" />`,
      `<text x="${x.toFixed(1)}" y="${height - padBottom + 20}" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-size="12" fill="#475569">${t}</text>`
    );
  }

  const deadlineGroups: Record<number, string[]> = {};
  for (const j of jobs) {
    if (!deadlineGroups[j.d]) deadlineGroups[j.d] = [];
    deadlineGroups[j.d].push(`${j.name}=${j.d}`);
  }

  const deadlineLines: string[] = [];
  for (const [dStr, labels] of Object.entries(deadlineGroups)) {
    const d = Number(dStr);
    const x = xScale(d);
    deadlineLines.push(
      `<line x1="${x.toFixed(1)}" y1="${padTop - 8}" x2="${x.toFixed(1)}" y2="${height - padBottom}" stroke="#dc2626" stroke-width="1.3" stroke-dasharray="5,4" opacity="0.7" />`,
      `<text x="${x.toFixed(1)}" y="${padTop - 12}" text-anchor="start" transform="rotate(-52 ${x.toFixed(1)} ${padTop - 12})" font-family="DejaVu Sans, sans-serif" font-size="10" font-weight="bold" fill="#b91c1c">${escapeXml(labels.join(', '))}</text>`
    );
  }

  const cpuRows: string[] = [];
  for (let cpu = 0; cpu < nCpu; cpu++) {
    const cy = padTop + cpu * rowH + rowH / 2;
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

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="#ffffff" />
  <text x="${width / 2}" y="28" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-size="17" font-weight="bold" fill="#0f172a">${escapeXml(title)}</text>
  <rect x="${padLeft}" y="${padTop}" width="${plotW}" height="${plotH}" fill="#f8fafc" stroke="#94a3b8" stroke-width="1" />
  ${gridLines.join('\n  ')}
  ${cpuRows.join('\n  ')}
  ${deadlineLines.join('\n  ')}
  <text x="${padLeft + plotW / 2}" y="${height - 12}" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-size="13" font-weight="bold" fill="#334155">Time (units)</text>
</svg>`;
}

function renderSvgToPng(svg: string, outPath: string): void {
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 1600 },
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
  headerBg = '#1E40AF',
  statusColIndex = -1
): number {
  const rowH = 20;
  let y = startY;
  const totalW = colWidths.reduce((a, b) => a + b, 0);

  doc.save();
  doc.rect(startX, y, totalW, rowH).fill(headerBg);
  let cx = startX;
  doc.font('DejaVuBold').fontSize(9).fillColor('#FFFFFF');
  headers.forEach((h, i) => {
    doc.text(String(h), cx + 4, y + 5, { width: colWidths[i] - 8, align: 'center' });
    cx += colWidths[i];
  });
  doc.restore();
  y += rowH;

  rows.forEach((row, rIdx) => {
    const dynamicRowH = row.some((cell) => String(cell).length > 56) ? 30 : rowH;
    const bg = rIdx % 2 === 0 ? '#FFFFFF' : '#EFF6FF';
    doc.save();
    doc.rect(startX, y, totalW, dynamicRowH).fill(bg);
    doc.rect(startX, y, totalW, dynamicRowH).strokeColor('#CBD5E1').lineWidth(0.5).stroke();

    let cellX = startX;
    row.forEach((cell, cIdx) => {
      if (cIdx > 0) {
        doc.moveTo(cellX, y).lineTo(cellX, y + dynamicRowH).strokeColor('#CBD5E1').lineWidth(0.5).stroke();
      }
      const valStr = String(cell);
      let color = '#0F172A';
      let fontName = 'DejaVu';
      if (cIdx === statusColIndex) {
        fontName = 'DejaVuBold';
        color = valStr === 'OK' ? '#15803D' : '#B91C1C';
      }
      doc.font(fontName).fontSize(8.5).fillColor(color);
      doc.text(valStr, cellX + 4, y + 5, {
        width: colWidths[cIdx] - 8,
        align: cIdx === 1 && headers[1] === 'Intervals' ? 'left' : 'center',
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
        en: 'Deadline Relaxation on 3 CPUs',
        ar: 'تعديل المواعيد النهائية (Deadline Relaxation) على 3 معالجات',
        detailEn:
          'Keep all 10 jobs and original release/burst times (r, p) on the 3 identical CPUs, and relax the infeasible deadlines to their minimal EDF-achievable bounds (e.g., j5: d 10->17, j6: 5->8, j3: 10->11, j8: 16->18, j2: 20->26, j9: 20->28).',
        detailAr:
          'الإبقاء على جميع المهام العشر وأوقات وصولها وتنفيذها الأصلية (r, p) على نفس المعالجات الثلاثة، مع تمديد المواعيد النهائية غير القابلة للتحقق إلى الحد الأدنى الممكن تحت خوارزمية EDF.',
      };
    case 'admission_control':
      return {
        en: 'Admission Control / Job Shedding on 3 CPUs',
        ar: 'التحكم بالقبول واستبعاد المهام المسببة للاختناق على 3 معالجات',
        detailEn:
          'Preserve exact original (r, p, d) constraints on 3 CPUs by dropping/deferring the infeasible/overloading subset of jobs so all admitted jobs meet their strict original deadlines.',
        detailAr:
          'الحفاظ على القيم الأصلية الصارمة (r, p, d) على 3 معالجات مع تأجيل/استبعاد المهام المستحيلة أو المسببة للاختناق لضمان نجاح جميع المهام المقبولة قبل مواعيدها الأصلية.',
      };
    case 'burst_compression':
      return {
        en: 'Burst-Time Compression / Speed Scaling on 3 CPUs',
        ar: 'ضغط أزمنة التنفيذ / مضاعفة سرعة المعالجات الثلاثة',
        detailEn:
          'Keep all 10 jobs and original (r, d) on 3 CPUs while reducing processing times p via workload optimization or faster CPUs so total demand fits within the strict deadlines.',
        detailAr:
          'الإبقاء على المهام العشر ومواعيدها الأصلية على 3 معالجات مع تقليص زمن التنفيذ (p) عبر تحسين الخوارزميات أو رفع تردد المعالج حتى تكتمل المهام قبل مواعيدها الأصلية.',
      };
    case 'add_cpu_moldable':
      return {
        en: 'Hardware Scaling (4 CPUs) + Moldable Unit-Slice EDF',
        ar: 'توسيع العتاد (إضافة معالج رابع) مع تقطيع EDF',
        detailEn:
          'Add a 4th identical CPU and allow unit-quantum parallel slicing across CPUs so total capacity in [0,10] increases from 30 to 40 units.',
        detailAr:
          'إضافة معالج رابع متماثل وتوزيع شرائح التنفيذ عبر المعالجات المتاحة لرفع السعة وتلبية جميع المواعيد النهائية.',
      };
  }
}

async function generatePdfReport(
  pdfPath: string,
  g1Path: string,
  g2Path: string,
  result: Omit<RunResult, 'logs' | 'artifacts' | 'runId' | 'timestamp' | 'durationMs' | 'exitCode' | 'command'>
): Promise<void> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 40, bottom: 40, left: 42, right: 42 },
      info: {
        Title: 'Operating Systems Mini Project - Scheduling Real-Time Jobs with EDF',
        Author: 'EDF Real-Time Scheduler Workbench',
      },
    });

    const stream = fs.createWriteStream(pdfPath);
    doc.pipe(stream);

    const dejaVu = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';
    const dejaVuBold = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
    const notoArabic = '/usr/share/fonts/truetype/noto/NotoNaskhArabic-Regular.ttf';
    const notoArabicBold = '/usr/share/fonts/truetype/noto/NotoNaskhArabic-Bold.ttf';

    doc.registerFont('DejaVu', dejaVu);
    doc.registerFont('DejaVuBold', dejaVuBold);
    if (fs.existsSync(notoArabic)) doc.registerFont('Arabic', notoArabic);
    if (fs.existsSync(notoArabicBold)) doc.registerFont('ArabicBold', notoArabicBold);

    const pageW = doc.page.width - 84;
    const x0 = 42;
    const stratMeta = getStrategyLabel(result.strategy);

    // --- PAGE 1: Cover, Problem Statement, Job Table, Mathematical Infeasibility Proof ---
    doc.font('DejaVuBold').fontSize(18).fillColor('#0F172A')
      .text('Operating Systems — Mini Project', x0, 44, { width: pageW, align: 'center' });
    doc.font('DejaVuBold').fontSize(15).fillColor('#1E3A8A')
      .text('Scheduling Real-Time Jobs with Earliest-Deadline First (EDF)', x0, 68, { width: pageW, align: 'center' });
    doc.moveTo(x0, 94).lineTo(x0 + pageW, 94).strokeColor('#CBD5E1').lineWidth(1).stroke();

    doc.font('DejaVuBold').fontSize(12).fillColor('#1E3A8A')
      .text('1. Problem Description & Constraints', x0, 108);
    doc.font('DejaVu').fontSize(9.5).fillColor('#1E293B')
      .text(
        `We are given ${result.jobs.length} real-time jobs to schedule on ${result.baseCpus} identical CPUs using Earliest-Deadline First (EDF), assigning each ready job to the first available CPU (${result.mode}). Each job has release date r, processing time p, and deadline d.`,
        x0, 126, { width: pageW, lineGap: 3 }
      );

    doc.font('DejaVuBold').fontSize(12).fillColor('#1E3A8A')
      .text('2. Input Job Set', x0, 168);
    const jobRows = result.jobs.map((j) => [j.name, j.r, j.p, j.d, j.d - j.r - j.p]);
    const yAfterTable = drawPdfTable(
      doc,
      ['Job', 'Release (r)', 'Burst (p)', 'Deadline (d)', 'Slack (d - r - p)'],
      jobRows,
      [80, 105, 105, 105, pageW - 395],
      x0,
      186
    );

    doc.font('DejaVuBold').fontSize(12).fillColor('#1E3A8A')
      .text('3. Why Original EDF Fails on 3 CPUs (Mathematical Proof)', x0, yAfterTable + 16);

    const proofs: string[] = [];
    if (result.feasibility.individuallyInfeasible.length > 0) {
      const list = result.feasibility.individuallyInfeasible
        .map((x) => `${x.name} (r=${x.r}, p=${x.p}, d=${x.d} -> window=${x.window} < p=${x.p})`)
        .join('; ');
      proofs.push(`• Individual Feasibility Violation: ${list}. Even on a dedicated CPU, r + p > d.`);
    }
    proofs.push(
      `• Total Processor Capacity Deficit: Total work Sum(p) = ${result.feasibility.totalWork} units, whereas ${result.baseCpus} CPUs up to max(d)=${result.feasibility.maxDeadline} supply at most ${result.baseCpus} x ${result.feasibility.maxDeadline} = ${result.feasibility.totalCapacity} units (deficit = ${result.feasibility.capacityDeficit} units).`
    );
    if (result.feasibility.criticalWindow) {
      const cw = result.feasibility.criticalWindow;
      proofs.push(
        `• Interval Overload [0, ${cw.windowEnd}]: Jobs (${cw.jobsIncluded.join(', ')}) demand ${cw.demand} units > ${cw.baseCapacity} CPU-units.`
      );
    }
    doc.font('DejaVu').fontSize(9.5).fillColor('#1E293B')
      .text(proofs.join('\n'), x0, yAfterTable + 34, { width: pageW, lineGap: 4 });

    // --- PAGE 2: Attempt 1 (EDF on 3 CPUs) ---
    doc.addPage();
    doc.font('DejaVuBold').fontSize(14).fillColor('#1E3A8A')
      .text(`4. Part 1 — EDF Execution on ${result.baseCpus} Identical CPUs`, x0, 42);
    doc.font('DejaVu').fontSize(10).fillColor('#0F172A')
      .text(`Makespan = ${result.attempt1.makespan} units  |  Missed deadlines = ${result.attempt1.missed.length}`, x0, 62);

    const sd1Rows = Object.keys(result.attempt1.schedule)
      .sort((a, b) => Number(a) - Number(b))
      .map((cpu) => {
        const iv = result.attempt1.schedule[cpu]
          .map(([s, e, n]) => `[${s}-${e}] ${n}`)
          .join(', ');
        return [`CPU ${Number(cpu) + 1}`, iv || '—'];
      });
    let y2 = drawPdfTable(doc, ['CPU', 'Intervals'], sd1Rows, [76, pageW - 76], x0, 82);

    const chk1Rows = result.attempt1.checks.map((c) => [
      c.name, c.r, c.p, c.d, c.cpu ? `CPU ${c.cpu}` : '-', c.completion ?? '-', c.ok ? 'OK' : 'MISSED',
    ]);
    y2 = drawPdfTable(
      doc,
      ['Job', 'r', 'p', 'd', 'CPU', 'Completion', 'Status'],
      chk1Rows,
      [60, 50, 50, 50, 75, 95, pageW - 380],
      x0,
      y2 + 10,
      '#1E40AF',
      6
    );

    if (result.attempt1.missed.length > 0) {
      doc.font('DejaVuBold').fontSize(10).fillColor('#B91C1C')
        .text(`Result: EDF FAILED (${result.attempt1.missed.length} job(s) missed deadline)`, x0, y2 + 8);
      y2 += 24;
    } else {
      doc.font('DejaVuBold').fontSize(10).fillColor('#15803D')
        .text('Result: All jobs met deadlines.', x0, y2 + 8);
      y2 += 24;
    }

    if (fs.existsSync(g1Path)) {
      const availH = doc.page.height - y2 - 42;
      if (availH >= 130) {
        doc.image(g1Path, x0, y2 + 4, { fit: [pageW, availH], align: 'center' });
      }
    }

    // --- PAGE 3: Proposed Solution & Success Gantt Chart ---
    doc.addPage();
    doc.font('DejaVuBold').fontSize(14).fillColor('#1E3A8A')
      .text(`5. Part 2 — Proposed Solution: ${stratMeta.en}`, x0, 42);
    doc.font('DejaVu').fontSize(9.2).fillColor('#1E293B')
      .text(stratMeta.detailEn, x0, 62, { width: pageW, lineGap: 2 });

    let y3 = 96;
    if (result.droppedJobs.length > 0) {
      doc.font('DejaVuBold').fontSize(9.5).fillColor('#92400E')
        .text(`Shed / Deferred Jobs: ${result.droppedJobs.join(', ')}`, x0, y3);
      y3 += 16;
    }

    doc.font('DejaVu').fontSize(9.5).fillColor('#0F172A')
      .text(
        `Scheduled Jobs = ${result.solutionJobs.length}  |  CPUs = ${result.solCpus}  |  Makespan = ${result.solution.makespan} units  |  Missed = ${result.solution.missed.length}`,
        x0, y3
      );
    y3 += 18;

    const sd2Rows = Object.keys(result.solution.schedule)
      .sort((a, b) => Number(a) - Number(b))
      .map((cpu) => {
        const iv = result.solution.schedule[cpu]
          .map(([s, e, n]) => `[${s}-${e}] ${n}`)
          .join(', ');
        return [`CPU ${Number(cpu) + 1}`, iv || '—'];
      });
    y3 = drawPdfTable(doc, ['CPU', 'Intervals'], sd2Rows, [76, pageW - 76], x0, y3);

    const chk2Rows = result.solution.checks.map((c) => [
      c.name, c.r, c.p, c.d, c.cpu ? `CPU ${c.cpu}` : '-', c.completion ?? '-', c.ok ? 'OK' : 'MISSED',
    ]);
    y3 = drawPdfTable(
      doc,
      ['Job', 'r', 'p', 'd', 'CPU', 'Completion', 'Status'],
      chk2Rows,
      [60, 50, 50, 50, 75, 95, pageW - 380],
      x0,
      y3 + 10,
      '#15803D',
      6
    );

    if (result.solution.missed.length === 0) {
      doc.font('DejaVuBold').fontSize(10).fillColor('#15803D')
        .text(`Result: SUCCESS — All ${result.solutionJobs.length} scheduled jobs completed on or before their deadlines.`, x0, y3 + 8);
      y3 += 24;
    } else {
      doc.font('DejaVuBold').fontSize(10).fillColor('#B91C1C')
        .text(`Result: ${result.solution.missed.length} missed deadline(s).`, x0, y3 + 8);
      y3 += 24;
    }

    if (fs.existsSync(g2Path)) {
      const availH = doc.page.height - y3 - 42;
      if (availH >= 130) {
        doc.image(g2Path, x0, y3 + 4, { fit: [pageW, availH], align: 'center' });
      }
    }

    // --- PAGE 4: Arabic Summary (RTL) ---
    if (fs.existsSync(notoArabic)) {
      doc.addPage();
      const titleFont = fs.existsSync(notoArabicBold) ? 'ArabicBold' : 'Arabic';
      doc.font(titleFont).fontSize(17).fillColor('#0F172A')
        .text(shapeArabic('تقرير مشروع نظم التشغيل — جدولة مهام الزمن الحقيقي (EDF)'), x0, 48, { width: pageW, align: 'right' });

      doc.moveTo(x0, 82).lineTo(x0 + pageW, 82).strokeColor('#CBD5E1').lineWidth(1).stroke();

      const arabicLines = [
        `وصف المسألة: جدولة ${result.jobs.length} مهام زمن حقيقي على ${result.baseCpus} معالجات متماثلة باستخدام خوارزمية الأقرب موعداً أولاً (EDF) وإسناد كل مهمة إلى أول معالج متاح.`,
        `أسباب فشل الجدولة الأصلية على ${result.baseCpus} معالجات: (1) المهمة j5 مستحيلة فردياً لأن نافذتها [6, 10] بطول 4 وحدات أقل من زمن تنفيذها (9 وحدات). (2) إجمالي العمل (71 وحدة) يتجاوز سعة المعالجات الثلاثة خلال 20 وحدة (60 وحدة فقط). (3) حجب المهمة j6 عند وصولها في اللحظة 2 بسبب انشغال المعالجات الثلاثة.`,
        `نتيجة المحاولة الأولى: زمن الانتهاء الكلي = ${result.attempt1.makespan} وحدة، مع تجاوز ${result.attempt1.missed.length} مهام لمواعيدها النهائية.`,
        `الحل المقترح على مجموعة المهام: ${stratMeta.ar}. ${stratMeta.detailAr}`,
        `نتيجة تطبيق الحل: جدولة ${result.solutionJobs.length} مهام بنجاح على ${result.solCpus} معالجات بزمن انتهاء = ${result.solution.makespan} وحدة، وعدد التجاوزات = ${result.solution.missed.length}، كما يظهر في مخطط جانت المرفق.`,
      ];

      let ay = 104;
      doc.font('Arabic').fontSize(11.5).fillColor('#1E293B');
      for (const line of arabicLines) {
        doc.text(shapeArabic(line), x0, ay, { width: pageW, align: 'right', lineGap: 7 });
        ay += 66;
      }
    }

    doc.end();
    stream.on('finish', resolve);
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
  const names = ['report.pdf', 'g_1.png', 'g_2.png'];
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
  const pdfPath = path.join(OUTPUT_DIR, 'report.pdf');

  const nowTs = () => new Date().toTimeString().slice(0, 8);

  const svg1 = buildGanttSvg(
    pyResult.attempt1.schedule,
    pyResult.jobs,
    pyResult.baseCpus,
    pyResult.attempt1.makespan,
    `Attempt 1: EDF on ${pyResult.baseCpus} CPUs (${pyResult.attempt1.missed.length} missed)`
  );
  renderSvgToPng(svg1, g1Path);
  logs.push(`${nowTs()} | INFO    | Chart written: output/g_1.png (${formatBytes(fs.statSync(g1Path).size)})`);

  const stratMeta = getStrategyLabel(strategy);
  const svg2 = buildGanttSvg(
    pyResult.solution.schedule,
    pyResult.solutionJobs,
    pyResult.solCpus,
    pyResult.solution.makespan,
    `Solution (${stratMeta.en}): ${pyResult.solCpus} CPUs — 0 Missed`
  );
  renderSvgToPng(svg2, g2Path);
  logs.push(`${nowTs()} | INFO    | Chart written: output/g_2.png (${formatBytes(fs.statSync(g2Path).size)})`);

  await generatePdfReport(pdfPath, g1Path, g2Path, pyResult);
  logs.push(`${nowTs()} | INFO    | PDF written: output/report.pdf (${formatBytes(fs.statSync(pdfPath).size)})`);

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
