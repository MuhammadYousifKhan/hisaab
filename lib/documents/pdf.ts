// A small, dependency-free PDF writer: headings, label/value pairs and tables with repeated headers, in the
// standard Helvetica fonts. Every string is escaped. The built-in fonts cover Latin text only, so documents are in
// English and name accounts by ID as well as by name.

const W = 612, H = 792, M = 48, CONTENT = W - M * 2;

/** Punctuation the app uses that the built-in fonts can't encode, written the plain way. */
const PLAIN: Record<string, string> = { '–': '-', '—': '-', '−': '-', '‘': "'", '’': "'", '“': '"', '”': '"', '·': '-', '•': '*', '→': '->', '≈': '~', '×': 'x', '÷': '/', '…': '...', '⁦': '', '⁩': '' };
export const toLatin = (s: string) => s.replace(/[^\x20-\x7e]/g, c => PLAIN[c] ?? '?');
const esc = (s: string) => toLatin(s).replace(/([\\()])/g, '\\$1');

// Helvetica advance widths for characters 32 to 126, in thousandths of the font size.
const WIDTHS = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
export function textWidth(s: string, size: number, bold = false): number {
  let w = 0;
  for (const c of toLatin(s)) w += WIDTHS[c.charCodeAt(0) - 32] ?? 556;
  return (w * size * (bold ? 1.07 : 1)) / 1000;
}
/** Break a string into lines that fit, at spaces where there are any. */
export function wrap(s: string, width: number, size: number, bold = false): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of toLatin(s).split(/\s+/).filter(Boolean)) {
    const next = line ? line + ' ' + word : word;
    if (textWidth(next, size, bold) <= width) { line = next; continue; }
    if (line) out.push(line);
    line = word;
    // A single word wider than the space (a long reference) is cut.
    while (textWidth(line, size, bold) > width && line.length > 1) {
      let cut = line.length - 1;
      while (cut > 1 && textWidth(line.slice(0, cut), size, bold) > width) cut--;
      out.push(line.slice(0, cut));
      line = line.slice(cut);
    }
  }
  out.push(line);
  return out;
}

export type Block =
  | { type: 'heading'; text: string }
  | { type: 'facts'; rows: [string, string][] }
  /** widths are relative; right marks the columns holding numbers. */
  | { type: 'table'; head: string[]; widths: number[]; right?: number[]; rows: string[][]; empty?: string; total?: string[] }
  | { type: 'text'; text: string; muted?: boolean };

const num = (n: number) => Math.round(n * 100) / 100;
const colour = { ink: '0.07 0.13 0.11', muted: '0.40 0.45 0.43', accent: '0.23 0.22 0.69', rule: '0.85 0.88 0.85', band: '0.93 0.95 0.92' };

function assemble(pages: string[]): Uint8Array<ArrayBuffer> {
  const objects: string[] = ['', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>'];
  const kids: number[] = [];
  for (const stream of pages) {
    const pageId = objects.length + 1;
    kids.push(pageId);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageId + 1} 0 R >>`);
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  }
  objects[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[1] = `<< /Type /Pages /Kids [${kids.map(k => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let output = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((o, i) => { offsets.push(Buffer.byteLength(output)); output += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(output);
  output += `xref\n0 ${offsets.length}\n0000000000 65535 f \n` + offsets.slice(1).map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new Uint8Array(Buffer.from(output));
}

const text = (x: number, y: number, s: string, size: number, o: { bold?: boolean; colour?: string } = {}) =>
  `BT /${o.bold ? 'F2' : 'F1'} ${size} Tf ${o.colour ?? colour.ink} rg 1 0 0 1 ${num(x)} ${num(y)} Tm (${esc(s)}) Tj ET`;
const rect = (x: number, y: number, w: number, h: number, fill: string) => `${fill} rg ${num(x)} ${num(y)} ${num(w)} ${num(h)} re f`;

export function documentPdf(title: string, subtitle: string, blocks: Block[]): Uint8Array<ArrayBuffer> {
  const pages: string[][] = [];
  let ops: string[] = [], y = 0;
  const newPage = () => {
    ops = [];
    pages.push(ops);
    if (pages.length === 1) {
      ops.push(rect(0, H - 96, W, 96, colour.accent), text(M, H - 44, 'Hisaab', 11, { bold: true, colour: '1 1 1' }), text(M, H - 68, title, 20, { bold: true, colour: '1 1 1' }), text(M, H - 84, subtitle, 9, { colour: '0.86 0.86 0.97' }));
      y = H - 124;
    } else {
      ops.push(text(M, H - 40, title + ' - continued', 9, { colour: colour.muted }));
      y = H - 64;
    }
  };
  const room = (h: number) => { if (y - h < M + 24) newPage(); };
  newPage();

  for (const b of blocks) {
    if (b.type === 'heading') {
      room(52);
      y -= 8;
      ops.push(text(M, y, b.text.toUpperCase(), 9, { bold: true, colour: colour.accent }));
      y -= 16;
    } else if (b.type === 'text') {
      for (const line of wrap(b.text, CONTENT, 9)) { room(13); ops.push(text(M, y, line, 9, { colour: b.muted ? colour.muted : colour.ink })); y -= 13; }
      y -= 5;
    } else if (b.type === 'facts') {
      for (const [k, v] of b.rows) {
        const lines = wrap(v, CONTENT - 170, 10, true);
        room(lines.length * 15);
        ops.push(text(M, y, k, 10, { colour: colour.muted }));
        for (const line of lines) { ops.push(text(M + 170, y, line, 10, { bold: true })); y -= 15; }
      }
      y -= 6;
    } else {
      const total = b.widths.reduce((s, w) => s + w, 0), widths = b.widths.map(w => (w / total) * CONTENT);
      const cells = (row: string[], size: number, bold: boolean) => row.map((c, i) => wrap(c, widths[i] - 10, size, bold));
      const draw = (row: string[], o: { bold?: boolean; head?: boolean }) => {
        const size = o.head ? 8 : 8.5, lines = cells(row, size, !!o.bold), h = Math.max(...lines.map(l => l.length)) * 11 + 6;
        if (o.head) ops.push(rect(M, y - h + 11, CONTENT, h, colour.band));
        let x = M;
        lines.forEach((col, i) => {
          col.forEach((line, k) => ops.push(text(b.right?.includes(i) ? x + widths[i] - 5 - textWidth(line, size, !!o.bold) : x + 5, y - k * 11, line, size, { bold: o.bold, colour: o.head ? colour.muted : colour.ink })));
          x += widths[i];
        });
        y -= h;
        ops.push(rect(M, y + 10, CONTENT, 0.5, colour.rule));
      };
      const header = () => draw(b.head, { bold: true, head: true });
      room(48);
      header();
      for (const row of b.rows) {
        const h = Math.max(...cells(row, 8.5, false).map(l => l.length)) * 11 + 6;
        if (y - h < M + 24) { newPage(); header(); }
        draw(row, {});
      }
      if (!b.rows.length) { room(18); ops.push(text(M + 5, y, b.empty ?? 'Nothing to show.', 9, { colour: colour.muted })); y -= 18; }
      if (b.total) { room(18); draw(b.total, { bold: true }); }
      y -= 8;
    }
  }
  return assemble(pages.map((p, i) => [...p, text(M, 28, 'Hisaab', 8, { colour: colour.muted }), text(W - M - 60, 28, `Page ${i + 1} of ${pages.length}`, 8, { colour: colour.muted })].join('\n')));
}

/** A plain list of lines, 44 to a page. */
export function textPdf(title: string, lines: string[]): Uint8Array<ArrayBuffer> {
  const wrapped = lines.flatMap(l => wrap(l, CONTENT, 10));
  const pages: string[][] = [];
  for (let i = 0; i < Math.max(1, wrapped.length); i += 44) pages.push(wrapped.slice(i, i + 44));
  return assemble(pages.map((page, index) => [
    text(M, 744, title, 18, { bold: true }),
    ...page.map((l, k) => text(M, 716 - k * 15, l, 10)),
    text(M, 28, `Hisaab | Page ${index + 1} of ${pages.length}`, 8, { colour: colour.muted }),
  ].join('\n')));
}

export function csvCell(value: unknown): string {
  const s = String(value ?? '');
  return '"' + (/^[\s]*[=+@-]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"';
}
/** A UTF-8 CSV with a byte-order mark, so spreadsheets read Urdu text correctly. */
export const csvFile = (rows: unknown[][]) => '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n');
