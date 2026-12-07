import { createHash } from 'crypto';
import path from 'path';
import JSZip from 'jszip';
import * as cheerio from 'cheerio';
import { getDocumentProxy } from 'unpdf';

export interface ExtractedSlideItem {
  title: string;
  bullets: string[];
  slide_type: 'title' | 'content';
}

const extractFileCache = new Map<
  string,
  { full_text: string; word_count: number; tables: string[][][]; slides: ExtractedSlideItem[] }
>();

export async function extractFileContent(fileBuffer: Buffer, originalName: string): Promise<{
  full_text: string;
  word_count: number;
  tables: string[][][];
  slides: ExtractedSlideItem[];
}> {
  const ext = path.extname(originalName || '').toLowerCase();
  const sha = createHash('sha256').update(fileBuffer).digest('hex') + ':' + ext;
  const cached = extractFileCache.get(sha);
  if (cached) {
    return {
      full_text: cached.full_text,
      word_count: cached.word_count,
      tables: cached.tables.map((t) => t.map((r) => [...r])),
      slides: cached.slides.map((s) => ({ ...s, bullets: [...(s.bullets || [])] })),
    };
  }

  let fullText = '';
  const tables: string[][][] = [];
  const slides: ExtractedSlideItem[] = [];

  if (ext === '.pdf') {
    const doc = await getDocumentProxy(new Uint8Array(fileBuffer), { verbosity: 0 });
    const maxPages = Math.min(80, Math.max(1, doc.numPages || 1));
    const pageResults: Array<{ text: string; lines: string[]; tableRows: string[][] }> = new Array(maxPages);
    const BATCH = 8;

    for (let start = 1; start <= maxPages; start += BATCH) {
      const end = Math.min(maxPages, start + BATCH - 1);
      const batchIndices = Array.from({ length: end - start + 1 }, (_v, k) => start + k);

      await Promise.all(
        batchIndices.map(async (pNum) => {
          const pg = await doc.getPage(pNum);
          const tc = await pg.getTextContent();
          const rowBuckets: Array<{ y: number; items: Array<{ x: number; str: string }> }> = [];

          for (const raw of tc.items as any[]) {
            const str = String(raw?.str || '').trim();
            if (!str) continue;
            const tr = Array.isArray(raw.transform) ? raw.transform : [12, 0, 0, 12, 0, 0];
            const x = Number(tr[4] || 0);
            const y = Number(tr[5] || 0);
            let bucket = rowBuckets.find((b) => Math.abs(b.y - y) <= 4.5);
            if (!bucket) {
              bucket = { y, items: [] };
              rowBuckets.push(bucket);
            }
            bucket.items.push({ x, str });
          }

          rowBuckets.sort((a, b) => b.y - a.y);
          const lines: string[] = [];
          const tableRows: string[][] = [];

          for (const b of rowBuckets) {
            const hasArabic = b.items.some((it) => /[\u0600-\u06FF]/.test(it.str));
            b.items.sort((a, c) => (hasArabic ? c.x - a.x : a.x - c.x));
            const joined = b.items.map((it) => it.str).join(' ').replace(/\s+/g, ' ').trim();
            if (joined) lines.push(joined);

            const sortedAsc = [...b.items].sort((a, c) => a.x - c.x);
            const cols: string[] = [];
            let curCol = '';
            let lastX = -9999;
            for (const it of sortedAsc) {
              if (lastX > -9000 && it.x - lastX > 38) {
                if (curCol.trim()) cols.push(curCol.trim());
                curCol = it.str;
              } else {
                curCol = curCol ? `${curCol} ${it.str}` : it.str;
              }
              lastX = it.x + it.str.length * 4.5;
            }
            if (curCol.trim()) cols.push(curCol.trim());
            if (cols.length >= 2 && cols.length <= 8) {
              tableRows.push(hasArabic ? [...cols].reverse() : cols);
            }
          }

          pageResults[pNum - 1] = { text: lines.join('\n'), lines, tableRows };
        })
      );
    }

    const pageTexts: string[] = [];
    for (let i = 0; i < pageResults.length; i++) {
      const pr = pageResults[i];
      if (!pr) continue;
      if (pr.text) pageTexts.push(pr.text);
      if (pr.lines.length > 0) {
        const cleanLines = pr.lines.filter((ln) => !/^[\d٠-٩]{1,3}$/.test(ln));
        if (cleanLines.length > 0) {
          slides.push({
            title: cleanLines[0].slice(0, 85),
            bullets: cleanLines.slice(1, 10).map((b) => b.slice(0, 220)),
            slide_type: slides.length === 0 ? 'title' : 'content',
          });
        }
      }
      if (pr.tableRows.length >= 3 && tables.length < 6) {
        tables.push(pr.tableRows.slice(0, 14));
      }
    }
    fullText = pageTexts.join('\n\n').trim();
  } else if (ext === '.pptx') {
    const zip = await JSZip.loadAsync(fileBuffer);
    const slideFiles = Object.keys(zip.files)
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
      .sort((a, b) => {
        const na = Number(a.match(/\d+/)?.[0] || 0);
        const nb = Number(b.match(/\d+/)?.[0] || 0);
        return na - nb;
      });
    const xmlList = await Promise.all(slideFiles.map((sPath) => zip.files[sPath].async('string')));
    for (let i = 0; i < xmlList.length; i++) {
      const $ = cheerio.load(xmlList[i], { xmlMode: true });
      const texts: string[] = [];
      $('a\\:p, p').each((_i, el) => {
        const line = $(el).text().replace(/\s+/g, ' ').trim();
        if (line) texts.push(line);
      });
      const title = texts[0] || `شريحة ${slides.length + 1}`;
      const bullets = texts.slice(1);
      slides.push({ title, bullets, slide_type: slides.length === 0 ? 'title' : 'content' });
      fullText += `${title}\n${bullets.join('\n')}\n\n`;
    }
    fullText = fullText.trim();
  } else if (ext === '.docx') {
    const zip = await JSZip.loadAsync(fileBuffer);
    const docXml = zip.files['word/document.xml'];
    if (docXml) {
      const xml = await docXml.async('string');
      const $ = cheerio.load(xml, { xmlMode: true });
      const paras: string[] = [];
      $('w\\:p').each((_i, el) => {
        const line = $(el).text().replace(/\s+/g, ' ').trim();
        if (line) paras.push(line);
      });
      fullText = paras.join('\n');
      $('w\\:tbl').each((_ti, tblEl) => {
        const tblRows: string[][] = [];
        $(tblEl)
          .find('w\\:tr')
          .each((_ri, trEl) => {
            const rowCells: string[] = [];
            $(trEl)
              .find('w\\:tc')
              .each((_ci, tcEl) => {
                rowCells.push($(tcEl).text().replace(/\s+/g, ' ').trim());
              });
            if (rowCells.length) tblRows.push(rowCells);
          });
        if (tblRows.length) tables.push(tblRows);
      });
    }
  } else {
    fullText = fileBuffer.toString('utf-8').trim();
  }

  const words = fullText ? fullText.split(/\s+/).filter(Boolean).length : 0;
  const result = { full_text: fullText, word_count: words, tables, slides };
  if (extractFileCache.size >= 24) {
    const oldestKey = extractFileCache.keys().next().value;
    if (oldestKey) extractFileCache.delete(oldestKey);
  }
  extractFileCache.set(sha, result);
  return result;
}
