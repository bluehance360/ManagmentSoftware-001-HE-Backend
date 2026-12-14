const { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand, ListObjectsV2Command } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const REGION = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION;
const BUCKET =
  process.env.AWS_S3_BUCKET ||
  process.env.AWS_BUCKET_NAME ||
  process.env.S3_BUCKET ||
  process.env.S3_BUCKET_NAME;

if (!REGION || !BUCKET) {
  console.warn('S3 is not fully configured. Missing AWS region or bucket environment variables.');
}

const s3 = new S3Client({
  region: REGION,
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
});

function ensureS3Config() {
  if (!REGION || !BUCKET) {
    const err = new Error(
      'S3 configuration missing: set AWS_REGION and one of AWS_S3_BUCKET/AWS_BUCKET_NAME/S3_BUCKET'
    );
    err.status = 500;
    throw err;
  }
}

function sanitizeFileName(name = '') {
  return name
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 140) || 'document';
}

const MIME_BY_EXT = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  heic: 'image/heic',
  heif: 'image/heif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  svg: 'image/svg+xml',
  txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  xml: 'application/xml',
};

function mimeFromName(name = '') {
  const ext = String(name).split('.').pop().toLowerCase();
  return MIME_BY_EXT[ext] || '';
}

/**
 * How a download link serves a file. Uploads can be any file type (e.g. an LMCS file), so only types
 * that are safe to show open in the browser (PDF, pictures except SVG, plain text, XML); the rest download.
 */
function contentDispositionFor(fileName, contentType) {
  const type = String(contentType || '').split(';')[0].trim().toLowerCase();
  const opensInBrowser =
    type === 'application/pdf' ||
    (type.startsWith('image/') && type !== 'image/svg+xml') ||
    type === 'text/plain' ||
    type === 'application/xml' ||
    type === 'text/xml';
  return `${opensInBrowser ? 'inline' : 'attachment'}; filename="${sanitizeFileName(fileName)}"`;
}

function buildDocumentKey(jobId, originalName) {
  const safeName = sanitizeFileName(originalName);
  const stamp = Date.now();
  const rand = Math.random().toString(36).slice(2, 10);
  return `jobs/${jobId}/documents/${stamp}-${rand}-${safeName}`;
}

function buildFsrAssetKey(jobId, originalName) {
  const safeName = sanitizeFileName(originalName);
  const stamp = Date.now();
  const rand = Math.random().toString(36).slice(2, 10);
  return `jobs/${jobId}/fsr/${stamp}-${rand}-${safeName}`;
}

function buildReceiptKey(jobId, originalName) {
  const safeName = sanitizeFileName(originalName);
  const stamp = Date.now();
  const rand = Math.random().toString(36).slice(2, 10);
  return `jobs/${jobId}/receipts/${stamp}-${rand}-${safeName}`;
}

async function getUploadUrl({ key, contentType, expiresIn = 300 }) {
  ensureS3Config();
  const command = new PutObjectCommand({
    Bucket: BUCKET,
    Key: key,
    ContentType: contentType || 'application/octet-stream',
  });
  return getSignedUrl(s3, command, { expiresIn });
}

async function getDownloadUrl({ key, fileName, contentType, expiresIn = 900 }) {
  ensureS3Config();
  const inferred = mimeFromName(fileName);
  const resolvedType =
    contentType && contentType !== 'application/octet-stream'
      ? contentType
      : inferred || contentType || undefined;
  const command = new GetObjectCommand({
    Bucket: BUCKET,
    Key: key,
    ResponseContentDisposition: contentDispositionFor(fileName, resolvedType),
    ...(resolvedType ? { ResponseContentType: resolvedType } : {}),
  });
  return getSignedUrl(s3, command, { expiresIn });
}

async function headObject(key) {
  ensureS3Config();
  return s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key }));
}

function isS3DeleteDisabled(env = process.env) {
  return env.S3_DELETE_DISABLED === 'true';
}

function fsrFolderPrefix(jobId) {
  const id = String(jobId);
  if (!/^[0-9a-fA-F]{24}$/.test(id)) {
    throw new Error('Invalid job id for FSR folder');
  }
  return `jobs/${id}/fsr/`;
}

async function listObjectKeys(prefix) {
  if (typeof prefix !== 'string' || !prefix.startsWith('jobs/')) {
    throw new Error('Refusing to list S3 keys outside jobs/');
  }
  ensureS3Config();
  const keys = [];
  let ContinuationToken;
  do {
    const res = await s3.send(
      new ListObjectsV2Command({ Bucket: BUCKET, Prefix: prefix, ContinuationToken })
    );
    for (const obj of res.Contents || []) keys.push(obj.Key);
    ContinuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (ContinuationToken);
  return keys;
}

async function deleteObject(key) {
  // Checked before ensureS3Config: dev shares prod's bucket and must never delete.
  if (isS3DeleteDisabled(process.env)) {
    console.log(`[S3] delete skipped (S3_DELETE_DISABLED): ${key}`);
    return { skipped: true };
  }
  ensureS3Config();
  await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
  return { skipped: false };
}

async function deleteFsrFolder(jobId) {
  const keys = await listObjectKeys(fsrFolderPrefix(jobId));
  let skipped = false;
  for (const key of keys) {
    const res = await deleteObject(key);
    if (res.skipped) skipped = true;
  }
  return { keys, skipped };
}

module.exports = {
  sanitizeFileName,
  contentDispositionFor,
  buildDocumentKey,
  buildFsrAssetKey,
  buildReceiptKey,
  getUploadUrl,
  getDownloadUrl,
  headObject,
  deleteObject,
  isS3DeleteDisabled,
  fsrFolderPrefix,
  listObjectKeys,
  deleteFsrFolder,
};
