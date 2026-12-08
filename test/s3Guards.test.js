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
