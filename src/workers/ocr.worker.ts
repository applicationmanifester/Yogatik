import { Job } from 'bullmq';
import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { Readable } from 'stream';
// pdf-parse v2 is a class-based API: new PDFParse({ data }) then getText().
// The v1 default-callable import no longer exists.
import { PDFParse } from 'pdf-parse';
import sharp from 'sharp';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';

const s3 = new S3Client({ region: process.env.AWS_REGION });
const bucket = process.env.S3_BUCKET;

export const processDocument = async (job: Job) => {
  if (!bucket) throw new Error('S3_BUCKET environment variable is required');
  const { key } = job.data;
  if (typeof key !== 'string' || !key) throw new Error('Invalid document key');
  const tmpDir = os.tmpdir();
  const safeName = path.basename(key).replace(/[^a-zA-Z0-9._-]/g, '_');
  const localPath = path.join(tmpDir, `${Date.now()}_${safeName}`);

  try {
    // download
    const data = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const buffer = await streamToBuffer(data.Body as Readable);
    await fs.writeFile(localPath, buffer);

    // simple OCR simulation: for PDFs use pdf-parse (v2 class API). The parser
    // is destroyed after use — it holds a pdf.js document open otherwise.
    let text = '';
    if (key.endsWith('.pdf')) {
      const parser = new PDFParse({ data: new Uint8Array(buffer) });
      try {
        const result = await parser.getText();
        text = result.text;
      } finally {
        await parser.destroy();
      }
    } else if (['.jpg', '.jpeg', '.png'].some(ext => key.endsWith(ext))) {
      const metadata = await sharp(buffer).metadata();
      text = JSON.stringify(metadata);
    }

    // Store OCR result in S3
    const ocrKey = `${key}_ocr.txt`
    await s3.send(new PutObjectCommand({
      Bucket: bucket,
      Key: ocrKey,
      Body: Buffer.from(text),
      ContentType: 'text/plain',
    }))
  } finally {
    await fs.unlink(localPath).catch(() => {});
  }
};

function streamToBuffer(stream: Readable): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    stream.on('data', chunk => chunks.push(chunk));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', err => reject(err));
  });
}
