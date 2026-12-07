import express from 'express';
import { createServer as createViteServer } from 'vite';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import multer from 'multer';
import {
  clearProseOverrides,
  DEFAULT_JOBS,
  OUTPUT_DIR,
  PROJECT_DIR,
  RunResult,
  executeRealEdfRun,
  getOutputArtifacts,
  listProjectFiles,
  saveProseOverrides,
} from './server/edfEngine.js';
import {
  buildDocumentFromCustomText,
  clearDetectorCache,
  DetectorId,
  DocumentExtractResult,
  extractReportDocument,
  runAllDetectors,
  runGetsolvedCheck,
  runIntentaCheck,
  runZeroGptCheck,
  SingleDetectorResult,
  UnifiedVerificationResult,
} from './server/detectorEngine.js';
import { applyTextReplacements } from './server/remediationEngine.js';
import { extractFileContent } from './server/fileExtractor.js';

const PORT = 3000;
let latestRun: RunResult | null = null;
let initialRunPromise: Promise<RunResult> | null = null;

const detectorUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
});

async function ensureInitialRun(): Promise<RunResult> {
  if (latestRun) return latestRun;
  if (!initialRunPromise) {
    initialRunPromise = executeRealEdfRun({
      jobs: DEFAULT_JOBS,
      baseCpus: 3,
      mode: 'non_preemptive',
      strategy: 'deadline_relaxation',
    })
      .then((res) => {
        latestRun = res;
        return res;
      })
      .finally(() => {
        initialRunPromise = null;
      });
  }
  return initialRunPromise;
}

const ALLOWED_COMMANDS: Record<string, { cmd: string; args: string[] }> = {
  'python3 main.py': { cmd: 'python3', args: ['main.py'] },
  'python3 --version': { cmd: 'python3', args: ['--version'] },
  'ls -lh output/': { cmd: 'ls', args: ['-lh', 'output/'] },
  'ls -la': { cmd: 'ls', args: ['-la'] },
  'cat requirements.txt': { cmd: 'cat', args: ['requirements.txt'] },
  'cat README.md': { cmd: 'cat', args: ['README.md'] },
  'wc -l main.py': { cmd: 'wc', args: ['-l', 'main.py'] },
};

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true, limit: '25mb' }));

  app.get('/api/state', async (_req, res) => {
    try {
      const result = await ensureInitialRun();
      res.json({
        run: result,
        files: listProjectFiles(),
        artifacts: getOutputArtifacts(),
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to load state' });
    }
  });

  app.post('/api/run', async (req, res) => {
    try {
      const result = await executeRealEdfRun(req.body || {});
      latestRun = result;
      res.json({
        run: result,
        files: listProjectFiles(),
        artifacts: getOutputArtifacts(),
      });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Execution failed' });
    }
  });

  app.post('/api/reset', async (_req, res) => {
    try {
      clearProseOverrides();
      clearDetectorCache();
      const result = await executeRealEdfRun({
        jobs: DEFAULT_JOBS,
        baseCpus: 3,
        mode: 'non_preemptive',
        strategy: 'deadline_relaxation',
      });
      latestRun = result;
      res.json({
        run: result,
        files: listProjectFiles(),
        artifacts: getOutputArtifacts(),
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Reset failed' });
    }
  });

  app.get('/api/files', (_req, res) => {
    res.json({
      files: listProjectFiles(),
      artifacts: getOutputArtifacts(),
    });
  });

  app.get('/api/file', (req, res) => {
    const relPath = String(req.query.path || '');
    const safeResolved = path.resolve(PROJECT_DIR, relPath);
    if (!safeResolved.startsWith(PROJECT_DIR + path.sep) || !fs.existsSync(safeResolved)) {
      return res.status(404).json({ error: 'File not found' });
    }
    const ext = path.extname(safeResolved).toLowerCase();
    if (ext === '.png' || ext === '.pdf') {
      return res.status(400).json({ error: 'Binary artifact — use /api/output/' });
    }
    const content = fs.readFileSync(safeResolved, 'utf-8');
    const st = fs.statSync(safeResolved);
    return res.json({
      relPath,
      sizeBytes: st.size,
      mtime: st.mtime.toISOString(),
      content,
    });
  });

  app.get('/api/output/:filename', async (req, res) => {
    const filename = path.basename(req.params.filename);
    if (!['EDF_Real_Time_Scheduling_3CPUs_Report.pdf', 'g_1.png', 'g_2.png'].includes(filename)) {
      return res.status(404).json({ error: 'Artifact not found' });
    }
    const filePath = path.join(OUTPUT_DIR, filename);
    if (!fs.existsSync(filePath)) {
      await ensureInitialRun().catch(() => null);
    }
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Artifact not generated yet' });
    }
    if (req.query.download === '1') {
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    } else {
      res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    }
    res.sendFile(filePath);
  });

  // ================= API: Real Plagiarism & AI Detectors (ZeroGPT, Intenta, Getsolved) =================
  async function resolveDetectorDocument(body: Record<string, unknown>): Promise<DocumentExtractResult> {
    const source = body?.source === 'text' ? 'text' : 'report';
    if (source === 'text') {
      if (typeof body.text !== 'string') {
        throw new Error('يرجى إدخال نص صالح للفحص.');
      }
      const sourceName =
        typeof body.sourceName === 'string' && body.sourceName.trim()
          ? body.sourceName.trim().slice(0, 120)
          : 'Custom Text Input';
      return buildDocumentFromCustomText(body.text, sourceName);
    }
    const reportPath = path.join(OUTPUT_DIR, 'EDF_Real_Time_Scheduling_3CPUs_Report.pdf');
    if (!fs.existsSync(reportPath)) {
      await ensureInitialRun();
    }
    return extractReportDocument();
  }

  app.get('/api/detectors/report-preview', async (_req, res) => {
    try {
      const reportPath = path.join(OUTPUT_DIR, 'EDF_Real_Time_Scheduling_3CPUs_Report.pdf');
      if (!fs.existsSync(reportPath)) {
        await ensureInitialRun();
      }
      const doc = await extractReportDocument();
      res.json({
        success: true,
        sourceName: doc.sourceName,
        totalPages: doc.totalPages,
        analyzedPages: doc.analyzedPages,
        totalWords: doc.totalWords,
        totalChars: doc.totalChars,
        segments: doc.segments,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/detectors/extract-file', detectorUpload.single('file'), async (req, res) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'يرجى اختيار ملف للفحص أولاً' });
      return;
    }
    try {
      const extracted = await extractFileContent(file.buffer, file.originalname || 'document.txt');
      if (!extracted.full_text || extracted.full_text.trim().length < 20) {
        res.status(400).json({ error: 'لم يتم العثور على نص كافٍ داخل الملف المرفق' });
        return;
      }
      res.json({
        success: true,
        filename: file.originalname || 'document.txt',
        text: extracted.full_text,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/detectors/zerogpt', async (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const doc = await resolveDetectorDocument(body);
      const result = await runZeroGptCheck(doc, { forceRefresh: Boolean(body.forceRefresh) });
      res.json({
        success: result.ok,
        sourceName: doc.sourceName,
        totalPages: doc.totalPages,
        analyzedPages: doc.analyzedPages,
        totalWords: doc.totalWords,
        result,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/detectors/intenta', async (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const doc = await resolveDetectorDocument(body);
      const result = await runIntentaCheck(doc, { forceRefresh: Boolean(body.forceRefresh) });
      res.json({
        success: result.ok,
        sourceName: doc.sourceName,
        totalPages: doc.totalPages,
        analyzedPages: doc.analyzedPages,
        totalWords: doc.totalWords,
        result,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/detectors/getsolved', async (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const doc = await resolveDetectorDocument(body);
      const result = await runGetsolvedCheck(doc, { forceRefresh: Boolean(body.forceRefresh) });
      res.json({
        success: result.ok,
        sourceName: doc.sourceName,
        totalPages: doc.totalPages,
        analyzedPages: doc.analyzedPages,
        totalWords: doc.totalWords,
        result,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/detectors/verify-all', async (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const doc = await resolveDetectorDocument(body);
      const unified = await runAllDetectors(doc, { forceRefresh: Boolean(body.forceRefresh) });
      res.json({
        success: true,
        ...unified,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/detectors/apply-fix', async (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const rawTarget = String(body.target || '').trim();
      const target: DetectorId | 'all' =
        rawTarget === 'zerogpt' || rawTarget === 'intenta' || rawTarget === 'getsolved' || rawTarget === 'all'
          ? rawTarget
          : (() => {
              throw new Error('قيمة target غير صالحة (يجب أن تكون zerogpt أو intenta أو getsolved أو all).');
            })();

      const source: 'report' | 'text' = body.source === 'text' ? 'text' : 'report';
      const rawFixes = Array.isArray(body.fixes) ? body.fixes : [];
      if (rawFixes.length === 0) {
        throw new Error('يرجى الموافقة على تعديل واحد على الأقل قبل التطبيق.');
      }

      const cleanFixes = rawFixes
        .slice(0, 50)
        .map((f: any) => ({
          originalText: String(f?.originalText || '').trim().slice(0, 20000),
          proposedText: String(f?.proposedText || '').trim().slice(0, 20000),
        }))
        .filter((f) => f.originalText.length > 0 && f.proposedText.length > 0 && f.originalText !== f.proposedText);

      if (cleanFixes.length === 0) {
        throw new Error('لم يتم العثور على تعديلات صالحة تختلف عن النص الأصلي.');
      }

      if (source === 'text') {
        if (typeof body.text !== 'string' || body.text.trim().length < 20) {
          throw new Error('النص الأصلي المطلوب معالجته قصير جداً أو مفقود.');
        }
        const sourceName =
          typeof body.sourceName === 'string' && body.sourceName.trim()
            ? body.sourceName.trim().slice(0, 120)
            : 'Custom Text Input';
        const { updatedText, appliedCount } = applyTextReplacements(body.text, cleanFixes);
        clearDetectorCache();
        const doc = buildDocumentFromCustomText(updatedText, sourceName);
        let result: SingleDetectorResult | undefined;
        let unified: UnifiedVerificationResult | undefined;
        if (target === 'all') {
          unified = await runAllDetectors(doc, { forceRefresh: true });
        } else if (target === 'zerogpt') {
          result = await runZeroGptCheck(doc, { forceRefresh: true });
        } else if (target === 'intenta') {
          result = await runIntentaCheck(doc, { forceRefresh: true });
        } else {
          result = await runGetsolvedCheck(doc, { forceRefresh: true });
        }
        res.json({
          success: true,
          source: 'text',
          target,
          appliedCount,
          updatedText,
          result,
          unified,
        });
        return;
      }

      // source === 'report': persist prose overrides + regenerate real PDF + re-measure live
      const appliedCount = saveProseOverrides(cleanFixes);
      const activeRun = await ensureInitialRun();
      latestRun = await executeRealEdfRun({
        jobs: activeRun.jobs || DEFAULT_JOBS,
        baseCpus: activeRun.baseCpus || 3,
        mode: activeRun.mode || 'non_preemptive',
        strategy: activeRun.strategy || 'deadline_relaxation',
      });
      clearDetectorCache();
      const doc = await extractReportDocument();
      let result: SingleDetectorResult | undefined;
      let unified: UnifiedVerificationResult | undefined;
      if (target === 'all') {
        unified = await runAllDetectors(doc, { forceRefresh: true });
      } else if (target === 'zerogpt') {
        result = await runZeroGptCheck(doc, { forceRefresh: true });
      } else if (target === 'intenta') {
        result = await runIntentaCheck(doc, { forceRefresh: true });
      } else {
        result = await runGetsolvedCheck(doc, { forceRefresh: true });
      }
      res.json({
        success: true,
        source: 'report',
        target,
        appliedCount,
        result,
        unified,
        run: latestRun,
        files: listProjectFiles(),
        artifacts: getOutputArtifacts(),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/terminal', async (req, res) => {
    const rawCmd = String(req.body?.command || '').trim();
    const spec = ALLOWED_COMMANDS[rawCmd];
    if (!spec) {
      return res.status(400).json({
        command: rawCmd,
        exitCode: 127,
        output: [
          `Command not in project allowlist: "${rawCmd}"`,
          `Allowed commands: ${Object.keys(ALLOWED_COMMANDS).join(', ')}`,
        ],
      });
    }

    const t0 = Date.now();
    const { exitCode, output } = await new Promise<{ exitCode: number; output: string[] }>((resolve) => {
      const child = spawn(spec.cmd, spec.args, { cwd: PROJECT_DIR });
      const lines: string[] = [];
      const handle = (buf: Buffer) => {
        for (const l of buf.toString('utf-8').split(/\r?\n/)) {
          if (l.length > 0) lines.push(l);
        }
      };
      child.stdout.on('data', handle);
      child.stderr.on('data', handle);
      child.on('close', (code) => resolve({ exitCode: code ?? 0, output: lines }));
      child.on('error', (err) => resolve({ exitCode: 1, output: [err.message] }));
    });

    res.json({
      command: rawCmd,
      exitCode,
      durationMs: Date.now() - t0,
      output,
      files: listProjectFiles(),
      artifacts: getOutputArtifacts(),
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`EDF Real-Time Workbench running on http://localhost:${PORT}`);
    void ensureInitialRun().catch((err) => {
      console.error('Initial EDF run failed:', err);
    });
  });
}

startServer();
