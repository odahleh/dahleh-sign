import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';

/** A two-page sample agreement used by tests and the demo seed. */
export async function sampleContract(opts: { rotateSecondPage?: boolean } = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const p1 = doc.addPage([595.28, 841.89]);
  p1.drawText('Residential Lease Agreement', { x: 60, y: 760, size: 20, font: bold });
  const body = [
    'This agreement is made between the Landlord and the Tenant named below.',
    'The Tenant agrees to rent the apartment for a period of twelve months',
    'and to pay the monthly rent on the first day of every month.',
    '',
    'The parties confirm that they have read and understood all terms.',
  ];
  body.forEach((line, i) => p1.drawText(line, { x: 60, y: 715 - i * 20, size: 12, font }));
  p1.drawText('Tenant name:', { x: 60, y: 560, size: 12, font });
  p1.drawLine({ start: { x: 150, y: 557 }, end: { x: 330, y: 557 }, thickness: 0.7, color: rgb(0.4, 0.4, 0.4) });
  p1.drawText('ID number:', { x: 60, y: 520, size: 12, font });
  p1.drawLine({ start: { x: 150, y: 517 }, end: { x: 330, y: 517 }, thickness: 0.7, color: rgb(0.4, 0.4, 0.4) });
  p1.drawText('I have read the building rules', { x: 84, y: 482, size: 12, font });
  p1.drawRectangle({ x: 60, y: 478, width: 14, height: 14, borderWidth: 0.8, borderColor: rgb(0.3, 0.3, 0.3) });
  const p2 = doc.addPage([595.28, 841.89]);
  p2.drawText('Signatures', { x: 60, y: 760, size: 16, font: bold });
  p2.drawText('Tenant signature:', { x: 60, y: 640, size: 12, font });
  p2.drawLine({ start: { x: 60, y: 580 }, end: { x: 260, y: 580 }, thickness: 0.7, color: rgb(0.4, 0.4, 0.4) });
  p2.drawText('Landlord signature:', { x: 320, y: 640, size: 12, font });
  p2.drawLine({ start: { x: 320, y: 580 }, end: { x: 520, y: 580 }, thickness: 0.7, color: rgb(0.4, 0.4, 0.4) });
  p2.drawText('Date:', { x: 60, y: 540, size: 12, font });
  if (opts.rotateSecondPage) p2.setRotation(degrees(90));
  return doc.save();
}

/** A small PNG "signature" (a diagonal stroke) as a data URL. */
export async function sampleSignature(): Promise<string> {
  const zlib = await import('node:zlib');
  const w = 120, h = 48;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const on = Math.abs(y - (h - 6 - Math.round((x / w) * (h - 12)) + Math.round(Math.sin(x / 6) * 5))) <= 1;
      const o = y * (w * 4 + 1) + 1 + x * 4;
      raw[o] = 20; raw[o + 1] = 30; raw[o + 2] = 90; raw[o + 3] = on ? 255 : 0;
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf: Buffer) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString('base64')}`;
}
