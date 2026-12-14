const test = require('node:test');
const assert = require('node:assert/strict');
const S3 = require('../src/services/S3Service');

test('isS3DeleteDisabled only for the exact string "true"', () => {
  assert.equal(S3.isS3DeleteDisabled({ S3_DELETE_DISABLED: 'true' }), true);
  assert.equal(S3.isS3DeleteDisabled({ S3_DELETE_DISABLED: 'false' }), false);
  assert.equal(S3.isS3DeleteDisabled({}), false);
});
test('fsrFolderPrefix builds the job FSR folder and rejects bad ids', () => {
  assert.equal(S3.fsrFolderPrefix('6b0f3ebb93e4c87613441292'), 'jobs/6b0f3ebb93e4c87613441292/fsr/');
  assert.throws(() => S3.fsrFolderPrefix(''), /Invalid job id/);
  assert.throws(() => S3.fsrFolderPrefix('../x'), /Invalid job id/);
});
test('deleteObject is skipped (no network, no config needed) when disabled', async () => {
  process.env.S3_DELETE_DISABLED = 'true';
  assert.deepEqual(await S3.deleteObject('jobs/6b0f3ebb93e4c87613441292/fsr/a.png'), { skipped: true });
});
test('listObjectKeys refuses prefixes outside jobs/', async () => {
  await assert.rejects(() => S3.listObjectKeys(''), /jobs\//);
});

// Uploads may be any file type, so only types that are safe to show open in the browser; the rest download.
test('contentDispositionFor: PDFs, pictures and plain text open in the browser', () => {
  assert.equal(S3.contentDispositionFor('report.pdf', 'application/pdf'), 'inline; filename="report.pdf"');
  assert.equal(S3.contentDispositionFor('photo.jpg', 'image/jpeg'), 'inline; filename="photo.jpg"');
  assert.equal(S3.contentDispositionFor('notes.txt', 'text/plain; charset=utf-8'), 'inline; filename="notes.txt"');
  assert.equal(S3.contentDispositionFor('form.xml', 'application/xml'), 'inline; filename="form.xml"');
});

test('contentDispositionFor: everything else downloads (an LMCS file, web pages, SVG, Word)', () => {
  assert.equal(S3.contentDispositionFor('site.lmcs', 'application/octet-stream'), 'attachment; filename="site.lmcs"');
  assert.equal(S3.contentDispositionFor('page.html', 'text/html'), 'attachment; filename="page.html"');
  assert.equal(S3.contentDispositionFor('logo.svg', 'image/svg+xml'), 'attachment; filename="logo.svg"');
  assert.equal(
    S3.contentDispositionFor('plan.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
    'attachment; filename="plan.docx"'
  );
  assert.equal(S3.contentDispositionFor('mystery', ''), 'attachment; filename="mystery"');
});
