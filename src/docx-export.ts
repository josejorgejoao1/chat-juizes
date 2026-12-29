/** Converts a reply written in markdown into a Word document. */
import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  LevelFormat,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { marked, type Token, type Tokens } from 'marked';

interface Style {
  bold?: boolean;
  italics?: boolean;
  strike?: boolean;
  font?: string;
}

// Characters that are not allowed in XML would make Word refuse the file.
const clean = (text: string) => text.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '');

function decode(text: string): string {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };
  return clean(text.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e: string) => entities[e]));
}

function runs(tokens: Token[] | undefined, style: Style = {}): TextRun[] {
  return (tokens ?? []).flatMap((token): TextRun[] => {
    switch (token.type) {
      case 'strong':
        return runs(token.tokens, { ...style, bold: true });
      case 'em':
        return runs(token.tokens, { ...style, italics: true });
      case 'del':
        return runs(token.tokens, { ...style, strike: true });
      case 'codespan':
        return [new TextRun({ ...style, font: 'Consolas', text: decode(token.text) })];
      case 'br':
        return [new TextRun({ break: 1 })];
      case 'link': {
        const link = token as Tokens.Link;
        const shown = runs(link.tokens, style);
        return link.href && link.href !== link.text ? [...shown, new TextRun({ ...style, text: ` (${clean(link.href)})` })] : shown;
      }
      case 'image':
        return [new TextRun({ ...style, text: decode((token as Tokens.Image).text) })];
      default: {
        const nested = (token as Tokens.Text).tokens;
        if (nested) return runs(nested, style);
        const text = decode((token as Tokens.Text).text ?? token.raw);
        return text.split('\n').map((line, i) => new TextRun({ ...style, text: line, break: i ? 1 : 0 }));
      }
    }
  });
}

const HEADINGS = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
];

let lists = 0;

function list(token: Tokens.List, level: number): (Paragraph | Table)[] {
  const instance = ++lists;
  return token.items.flatMap((item) => {
    const out: (Paragraph | Table)[] = [];
    let first = true;
    for (const child of item.tokens) {
      if (child.type === 'list') {
        out.push(...list(child as Tokens.List, Math.min(level + 1, 8)));
      } else if (child.type === 'text' || child.type === 'paragraph') {
        out.push(
          new Paragraph({
            children: runs((child as Tokens.Text).tokens ?? [child]),
            ...(!first
              ? { indent: { left: 720 * (level + 1) } }
              : token.ordered
                ? { numbering: { reference: 'ordered', level, instance } }
                : { bullet: { level } }),
          }),
        );
        first = false;
      } else if (child.type !== 'space' && child.type !== 'checkbox') {
        out.push(...blocks([child]));
      }
    }
    return out;
  });
}

function blocks(tokens: Token[], indent = 0): (Paragraph | Table)[] {
  const left = indent ? { indent: { left: indent } } : {};
  return tokens.flatMap((token): (Paragraph | Table)[] => {
    switch (token.type) {
      case 'space':
        return [];
      case 'heading':
        return [new Paragraph({ heading: HEADINGS[token.depth - 1], children: runs(token.tokens), ...left })];
      case 'list':
        return list(token as Tokens.List, 0);
      case 'blockquote':
        return blocks((token as Tokens.Blockquote).tokens, indent + 567);
      case 'code':
        return (token as Tokens.Code).text
          .split('\n')
          .map((line) => new Paragraph({ children: [new TextRun({ text: clean(line), font: 'Consolas' })], ...left }));
      case 'hr':
        return [new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, space: 1, color: '999999' } } })];
      case 'table': {
        const table = token as Tokens.Table;
        const row = (cells: Tokens.TableCell[], header: boolean) =>
          new TableRow({
            tableHeader: header,
            children: cells.map(
              (cell) => new TableCell({ children: [new Paragraph({ children: runs(cell.tokens, { bold: header }) })] }),
            ),
          });
        return [
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [row(table.header, true), ...table.rows.map((r) => row(r, false))],
          }),
          new Paragraph({}),
        ];
      }
      default:
        return [new Paragraph({ children: runs((token as Tokens.Paragraph).tokens ?? [token]), ...left })];
    }
  });
}

export function markdownToDocx(markdown: string): Promise<Blob> {
  const document = new Document({
    styles: {
      default: {
        document: { run: { font: 'Calibri', size: 22, language: { value: 'pt-PT' } }, paragraph: { spacing: { after: 120 } } },
      },
    },
    numbering: {
      config: [
        {
          reference: 'ordered',
          levels: Array.from({ length: 9 }, (_, level) => ({
            level,
            format: LevelFormat.DECIMAL,
            text: `%${level + 1}.`,
            alignment: AlignmentType.START,
            style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
          })),
        },
      ],
    },
    sections: [{ children: blocks(marked.lexer(markdown, { gfm: true, breaks: true })) }],
  });
  return Packer.toBlob(document);
}
