import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Header,
  HeadingLevel,
  LevelFormat,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type ParagraphChild,
} from 'docx';
import { marked, type Token, type Tokens } from 'marked';

export interface DocxMeta {
  /** Document title shown at the top (e.g. "Proposal: Acme customer portal"). */
  title: string;
  /** Optional line under the title (e.g. "Prepared by Nova"). */
  subtitle?: string;
  /** Date shown under the title; defaults to today. */
  date?: string;
  /** Semantic document version (e.g. "1.2.0"); shown in the page header. */
  version?: string | number;
}

/** Page header "<type> • <name> • v<version>", splitting the title at its first colon. */
export function headerText(meta: Pick<DocxMeta, 'title' | 'version'>): string {
  const parts = meta.title.split(/:(.*)/s).map((p) => (p ?? '').trim()).filter(Boolean);
  const v = String(meta.version ?? '').trim().replace(/^v(ersion)?\s*/i, '');
  if (v) parts.push(`v${v}`);
  return parts.join(' • ');
}

const FONT = 'Calibri';
const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4];

interface Style {
  bold?: boolean;
  italics?: boolean;
  strike?: boolean;
  code?: boolean;
}

/** Inline Markdown tokens -> runs (bold/italic/code/links/line breaks). */
function inline(tokens: Token[] | undefined, style: Style = {}): ParagraphChild[] {
  const out: ParagraphChild[] = [];
  for (const t of tokens ?? []) {
    switch (t.type) {
      case 'strong':
        out.push(...inline((t as Tokens.Strong).tokens, { ...style, bold: true }));
        break;
      case 'em':
        out.push(...inline((t as Tokens.Em).tokens, { ...style, italics: true }));
        break;
      case 'del':
        out.push(...inline((t as Tokens.Del).tokens, { ...style, strike: true }));
        break;
      case 'codespan':
        out.push(run(unescape((t as Tokens.Codespan).text), { ...style, code: true }));
        break;
      case 'br':
        out.push(new TextRun({ break: 1 }));
        break;
      case 'link': {
        const l = t as Tokens.Link;
        out.push(
          new ExternalHyperlink({
            link: l.href,
            children: [new TextRun({ text: plain(l.tokens) || l.href, style: 'Hyperlink', font: FONT })],
          }),
        );
        break;
      }
      case 'text': {
        const tx = t as Tokens.Text;
        if (tx.tokens?.length) out.push(...inline(tx.tokens, style));
        else out.push(run(unescape(tx.text), style));
        break;
      }
      case 'escape':
        out.push(run((t as Tokens.Escape).text, style));
        break;
      default:
        if ('text' in t && typeof t.text === 'string') out.push(run(unescape(t.text), style));
    }
  }
  return out;
}

function run(text: string, s: Style): TextRun {
  return new TextRun({
    text,
    bold: s.bold,
    italics: s.italics,
    strike: s.strike,
    font: s.code ? 'Consolas' : FONT,
  });
}

function plain(tokens: Token[] | undefined): string {
  return (tokens ?? []).map((t) => ('tokens' in t && t.tokens ? plain(t.tokens as Token[]) : 'text' in t ? String(t.text) : '')).join('');
}

/** marked keeps HTML entities in raw text (&amp; etc.); Word wants the characters. */
function unescape(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/** Block Markdown tokens -> paragraphs and tables. */
function blocks(tokens: Token[], listDepth = 0): Array<Paragraph | Table> {
  const out: Array<Paragraph | Table> = [];
  for (const t of tokens) {
    switch (t.type) {
      case 'heading': {
        const h = t as Tokens.Heading;
        out.push(new Paragraph({ heading: HEADINGS[Math.min(h.depth, 4) - 1], children: inline(h.tokens) }));
        break;
      }
      case 'paragraph':
        out.push(new Paragraph({ children: inline((t as Tokens.Paragraph).tokens), spacing: { after: 120 } }));
        break;
      case 'text': {
        // Tight list items carry 'text' blocks with inline children.
        const tx = t as Tokens.Text;
        out.push(new Paragraph({ children: inline(tx.tokens ?? [{ type: 'text', raw: tx.raw, text: tx.text } as Token]) }));
        break;
      }
      case 'list': {
        const l = t as Tokens.List;
        for (const item of l.items) {
          const [first, ...rest] = item.tokens;
          const textRuns = first && (first.type === 'text' || first.type === 'paragraph') ? inline((first as Tokens.Text).tokens ?? [first]) : [];
          // Task-list items keep their box
          const firstRuns = item.task ? [run(item.checked ? '☑ ' : '☐ ', {}), ...textRuns] : textRuns;
          out.push(
            new Paragraph({
              children: firstRuns,
              ...(l.ordered
                ? { numbering: { reference: 'numbered', level: Math.min(listDepth, 2) } }
                : { bullet: { level: Math.min(listDepth, 2) } }),
            }),
          );
          const remaining = first && (first.type === 'text' || first.type === 'paragraph') ? rest : item.tokens;
          for (const sub of remaining) {
            if (sub.type === 'list') out.push(...blocks([sub], listDepth + 1));
            else out.push(...blocks([sub], listDepth));
          }
        }
        break;
      }
      case 'table':
        out.push(table(t as Tokens.Table));
        break;
      case 'blockquote':
        out.push(...blocks((t as Tokens.Blockquote).tokens, listDepth));
        break;
      case 'code':
        for (const line of (t as Tokens.Code).text.split('\n')) {
          out.push(new Paragraph({ children: [run(line || ' ', { code: true })] }));
        }
        break;
      case 'hr':
        out.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'BFBFBF', space: 1 } } }));
        break;
      case 'space':
        break;
      default:
        if ('text' in t && typeof t.text === 'string' && t.text.trim()) {
          out.push(new Paragraph({ children: [run(unescape(t.text), {})] }));
        }
    }
  }
  return out;
}

function table(t: Tokens.Table): Table {
  const cell = (c: Tokens.TableCell, header: boolean) =>
    new TableCell({
      children: [new Paragraph({ children: inline(c.tokens, { bold: header }) })],
      shading: header ? { type: ShadingType.CLEAR, color: 'auto', fill: 'E7ECF4' } : undefined,
      margins: { top: 60, bottom: 60, left: 100, right: 100 },
    });
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({ tableHeader: true, children: t.header.map((c) => cell(c, true)) }),
      ...t.rows.map((r) => new TableRow({ children: r.map((c) => cell(c, false)) })),
    ],
  });
}

/** Render Markdown as a .docx (title block + body). */
export async function markdownToDocx(markdown: string, meta: DocxMeta): Promise<Buffer> {
  const tokens = marked.lexer(markdown);
  // Drop a leading H1 that just repeats the title.
  if (tokens[0]?.type === 'heading' && (tokens[0] as Tokens.Heading).depth === 1 && plain((tokens[0] as Tokens.Heading).tokens).trim() === meta.title.trim()) {
    tokens.shift();
  }
  const date = meta.date ?? new Date().toISOString().slice(0, 10);
  const header: Paragraph[] = [
    new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: meta.title, font: FONT })] }),
    ...(meta.subtitle ? [new Paragraph({ children: [new TextRun({ text: meta.subtitle, italics: true, font: FONT, color: '595959' })] })] : []),
    new Paragraph({ children: [new TextRun({ text: date, font: FONT, color: '595959' })], spacing: { after: 240 } }),
  ];
  const doc = new Document({
    creator: 'Nova',
    title: meta.title,
    styles: { default: { document: { run: { font: FONT, size: 22 } } } },
    numbering: {
      config: [
        {
          reference: 'numbered',
          levels: [0, 1, 2].map((level) => ({
            level,
            format: [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN][level],
            text: `%${level + 1}.`,
            alignment: AlignmentType.START,
            style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
          })),
        },
      ],
    },
    sections: [
      {
        headers: {
          default: new Header({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [new TextRun({ text: headerText(meta), font: FONT, size: 18, color: '7F7F7F' })],
              }),
            ],
          }),
        },
        children: [...header, ...blocks(tokens)],
      },
    ],
  });
  return Packer.toBuffer(doc);
}

/** A safe .docx filename from a title. */
export function docxFilename(title: string): string {
  const base = title.replace(/[^\p{L}\p{N} _.-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'document';
  return `${base}.docx`;
}
