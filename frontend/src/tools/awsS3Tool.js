/**
 * AWS S3 tool — upload, download, list, and delete objects in Amazon S3.
 * Requires AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_REGION env vars.
 * Bucket name passed per-call or via AWS_S3_BUCKET env var.
 */
import { S3Client, PutObjectCommand, GetObjectCommand, ListObjectsV2Command, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const clients = new Map();

function getClient(ctx) {
  const accessKeyId = ctx?.awsAccessKeyId || globalThis.process?.env?.AWS_ACCESS_KEY_ID;
  const secretAccessKey = ctx?.awsSecretAccessKey || globalThis.process?.env?.AWS_SECRET_ACCESS_KEY;
  const region = ctx?.awsRegion || globalThis.process?.env?.AWS_REGION;
  if (!accessKeyId || !secretAccessKey || !region) {
    throw new Error('AWS credentials not configured — set AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_REGION');
  }
  const key = `${accessKeyId}:${region}`;
  if (!clients.has(key)) {
    clients.set(key, new S3Client({ region, credentials: { accessKeyId, secretAccessKey } }));
  }
  return clients.get(key);
}

export const awsS3Tool = {
  schema: {
    type: 'function',
    function: {
      name: 'aws_s3',
      description: 'Amazon S3 operations: upload, download (signed URL), list objects, delete object.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'S3 action: upload | download | list | delete' },
          bucket: { type: 'string', description: 'S3 bucket name (defaults to AWS_S3_BUCKET env var)' },
          key: { type: 'string', description: 'Object key (file path in bucket)' },
          body: { type: 'string', description: 'File content to upload (for upload action)' },
          contentType: { type: 'string', description: 'MIME type of uploaded content', default: 'application/octet-stream' },
          expiresIn: { type: 'number', description: 'Signed URL expiry seconds (for download)', default: 3600 },
          prefix: { type: 'string', description: 'List prefix filter', default: '' },
          maxKeys: { type: 'number', description: 'Max keys to list', default: 1000 },
        },
        required: ['action'],
      },
    },
  },
  execute: async ({ action, bucket, key, body, contentType = 'application/octet-stream', expiresIn = 3600, prefix = '', maxKeys = 1000 }, ctx) => {
    const client = getClient(ctx);
    const Bucket = bucket || globalThis.process?.env?.AWS_S3_BUCKET;
    if (!Bucket) throw new Error('S3 bucket not specified');

    switch (action) {
      case 'upload': {
        if (!key) throw new Error('key is required for upload');
        if (body === undefined) throw new Error('body is required for upload');
        const cmd = new PutObjectCommand({ Bucket, Key: key, Body: body, ContentType: contentType });
        await client.send(cmd);
        return { success: true, bucket, key, url: `https://${Bucket}.s3.${globalThis.process?.env?.AWS_REGION}.amazonaws.com/${key}` };
      }
      case 'download': {
        if (!key) throw new Error('key is required for download');
        const cmd = new GetObjectCommand({ Bucket, Key: key });
        const url = await getSignedUrl(client, cmd, { expiresIn });
        return { success: true, url, expiresIn };
      }
      case 'list': {
        const cmd = new ListObjectsV2Command({ Bucket, Prefix: prefix, MaxKeys: maxKeys });
        const res = await client.send(cmd);
        return { success: true, objects: (res.Contents || []).map(o => ({ key: o.Key, size: o.Size, lastModified: o.LastModified })) };
      }
      case 'delete': {
        if (!key) throw new Error('key is required for delete');
        const cmd = new DeleteObjectCommand({ Bucket, Key: key });
        await client.send(cmd);
        return { success: true, deletedKey: key };
      }
      default:
        throw new Error(`Unknown S3 action: ${action}`);
    }
  },
};
