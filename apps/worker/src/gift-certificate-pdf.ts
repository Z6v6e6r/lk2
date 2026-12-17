import { readFile } from 'node:fs/promises';

import * as fontkit from 'fontkit';
import PDFDocument from 'pdfkit';

const REGULAR_FONT_URL = new URL(
  '../../web/src/assets/home/InterDisplay-Regular.woff2',
  import.meta.url,
);
const AMOUNT_FONT_URL = new URL(
  '../../web/src/assets/home/InterDisplay-Medium.woff2',
  import.meta.url,
);

interface OutlineFont {
  readonly unitsPerEm: number;
  readonly capHeight: number;
  layout(
    text: string,
    features?: string[],
  ): {
    readonly glyphs: readonly { readonly path: { toSVG(): string } }[];
    readonly positions: readonly {
      readonly xAdvance: number;
      readonly yAdvance: number;
      readonly xOffset: number;
      readonly yOffset: number;
    }[];
  };
}

let fontsPromise:
  Promise<{ readonly regular: OutlineFont; readonly amount: OutlineFont }> | undefined;

function fonts(): Promise<{ readonly regular: OutlineFont; readonly amount: OutlineFont }> {
  fontsPromise ??= Promise.all([readFile(REGULAR_FONT_URL), readFile(AMOUNT_FONT_URL)]).then(
    ([regular, amount]) => ({
      regular: fontkit.create(regular) as OutlineFont,
      amount: fontkit.create(amount) as OutlineFont,
    }),
  );
  return fontsPromise;
}

export function formatGiftCertificateArtworkAmount(amountMinor: number): string {
  return `${new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: amountMinor % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amountMinor / 100)}₽`;
}

function textWidth(font: OutlineFont, text: string, size: number): number {
  const layout = font.layout(text);
  return (
    layout.positions.reduce((width, position) => width + position.xAdvance, 0) *
    (size / font.unitsPerEm)
  );
}

function wrap(font: OutlineFont, value: string, size: number, maxWidth: number): string[] {
  const output: string[] = [];
  for (const paragraph of value.split('\n')) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && textWidth(font, candidate, size) > maxWidth) {
        output.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    output.push(line);
  }
  return output;
}

function drawLine(input: {
  readonly document: PDFKit.PDFDocument;
  readonly overlay?: string[] | undefined;
  readonly font: OutlineFont;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly color: string;
  readonly width?: number;
  readonly align?: 'left' | 'center' | 'right';
  readonly features?: string[];
  readonly tilt?: number;
  readonly spacing?: number;
}): void {
  const layout = input.font.layout(input.text, input.features);
  const scale = input.size / input.font.unitsPerEm;
  const spacing = input.spacing ?? 0;
  const width =
    layout.positions.reduce((total, position) => total + position.xAdvance, 0) * scale +
    Math.max(0, layout.glyphs.length - 1) * spacing;
  const offset =
    input.align === 'center' && input.width
      ? (input.width - width) / 2
      : input.align === 'right' && input.width
        ? input.width - width
        : 0;
  let cursor = input.x + offset;
  input.document.fillColor(input.color);
  for (let index = 0; index < layout.glyphs.length; index += 1) {
    const glyph = layout.glyphs[index];
    const position = layout.positions[index];
    if (!glyph || !position) continue;
    const x = cursor + position.xOffset * scale;
    const y = input.y - position.yOffset * scale;
    const path = glyph.path.toSVG();
    if (path)
      input.overlay?.push(
        `<path transform="translate(${x} ${y}) matrix(1 0 ${-(input.tilt ?? 0)} 1 0 0) scale(${scale} ${-scale})" d="${path}"/>`,
      );
    input.document
      .save()
      .translate(x, y)
      .transform(1, 0, -(input.tilt ?? 0), 1, 0, 0)
      .scale(scale, -scale)
      .path(path)
      .fill(input.color)
      .restore();
    cursor += position.xAdvance * scale + spacing;
  }
}

function drawAmount(
  document: PDFKit.PDFDocument,
  font: OutlineFont,
  input: GiftCertificatePdfInput,
  pageWidth: number,
  pageHeight: number,
  overlay?: string[],
): void {
  const text = formatGiftCertificateArtworkAmount(input.amountMinor);
  const width = pageWidth * 0.155;
  const height = pageHeight * 0.075;
  const x = Math.min((input.amountXPercent / 100) * pageWidth, pageWidth - width);
  const y = Math.min((input.amountYPercent / 100) * pageHeight, pageHeight - height);
  const strokeWidth = pageWidth * 0.002;
  const size = pageWidth * Math.min(0.032, 0.2 / text.length);
  const capHeight = (font.capHeight / font.unitsPerEm) * size;
  const tilt = 0.22;

  overlay?.push(
    `<rect x="${x + strokeWidth / 2}" y="${y + strokeWidth / 2}" width="${width - strokeWidth}" height="${height - strokeWidth}" stroke="white" fill="none" stroke-width="${strokeWidth}"/>`,
  );
  document
    .save()
    .lineWidth(strokeWidth)
    .rect(x + strokeWidth / 2, y + strokeWidth / 2, width - strokeWidth, height - strokeWidth)
    .stroke('#ffffff')
    .restore();
  drawLine({
    overlay,
    document,
    font,
    text,
    x: x - (capHeight * tilt) / 2,
    y: y + (height + capHeight) / 2,
    size,
    color: '#ffffff',
    width,
    align: 'center',
    features: ['zero'],
    tilt,
    spacing: size * 0.025,
  });
}

function drawText(input: {
  readonly document: PDFKit.PDFDocument;
  readonly overlay?: string[] | undefined;
  readonly font: OutlineFont;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly color: string;
  readonly width: number;
  readonly align?: 'left' | 'center' | 'right';
  readonly lineHeight?: number;
  readonly maxLines?: number;
}): void {
  const lines = wrap(input.font, input.text, input.size, input.width);
  const maxLines = input.maxLines ?? lines.length;
  const lineHeight = input.lineHeight ?? input.size * 1.25;
  lines.slice(0, maxLines).forEach((line, index) => {
    drawLine({
      overlay: input.overlay,
      document: input.document,
      font: input.font,
      text:
        index === maxLines - 1 && lines.length > maxLines
          ? `${line.replace(/[.,;:!?]?$/, '')}…`
          : line,
      x: input.x,
      y: input.y + input.size + index * lineHeight,
      size: input.size,
      color: input.color,
      width: input.width,
      ...(input.align ? { align: input.align } : {}),
    });
  });
}

export interface GiftCertificatePdfInput {
  readonly certificateNumber: string;
  readonly activationCode: string;
  readonly recipientName: string;
  readonly recipientMessage: string | null;
  readonly designTitle: string;
  readonly amountMinor: number;
  readonly codeXPercent: number;
  readonly codeYPercent: number;
  readonly amountXPercent: number;
  readonly amountYPercent: number;
  readonly validityStart: 'ISSUE' | 'ACTIVATION';
  readonly validityDays: number;
  readonly activationDeadlineDays: number | null;
  readonly designImagePng?: Buffer;
}

export async function renderGiftCertificatePdf(
  input: GiftCertificatePdfInput,
  overlay?: string[],
): Promise<Buffer> {
  const loadedFonts = await fonts();
  return new Promise<Buffer>((resolve, reject) => {
    const document = new PDFDocument({
      size: [842, 542],
      margin: 0,
      info: {
        Title: `Подарочный сертификат ${input.certificateNumber}`,
        Author: 'ПадлхАБ',
        Subject: 'Подарочный сертификат ПадлхАБ',
        Creator: 'ПадлхАБ — выпуск сертификатов',
        CreationDate: new Date(0),
        ModDate: new Date(0),
      },
    });
    const chunks: Buffer[] = [];
    document.on('data', (chunk: Buffer) => chunks.push(chunk));
    document.on('error', reject);
    document.on('end', () => resolve(Buffer.concat(chunks)));

    const pageWidth = 842;
    const pageHeight = 542;
    document.rect(0, 0, pageWidth, pageHeight).fill('#b9bfd2');
    if (input.designImagePng) {
      document.image(input.designImagePng, 0, 0, {
        width: pageWidth,
        height: pageHeight,
        cover: [pageWidth, pageHeight],
        align: 'center',
        valign: 'center',
      });
    }

    // The uploaded artwork is the complete first page. Only the certificate code and
    // the server-priced denomination are overlaid in the reserved bottom zones.
    drawText({
      overlay,
      document,
      font: loadedFonts.regular,
      text: input.activationCode,
      x: (input.codeXPercent / 100) * pageWidth,
      y: (input.codeYPercent / 100) * pageHeight,
      size: 17,
      color: '#ffffff',
      width: 390,
      maxLines: 1,
    });
    drawAmount(document, loadedFonts.amount, input, pageWidth, pageHeight, overlay);

    document.end();
  });
}
