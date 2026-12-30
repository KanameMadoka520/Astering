import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('./receipt.js', import.meta.url), 'utf8');
const validate = runInNewContext(`${source}\nreceiptError`);
const candidate = {
  version: '3.0.0-dev', revision: '3fbcffdfa973', archiveSha256: 'a'.repeat(64), executableSha256: '',
};
const fields = [['model', 120], ['cleanup', 1000, true]];
const stepIds = ['E037-1', 'E146-1'];
const receipt = {
  schema: 'astering.android-field.v1', candidate, language: 'en',
  device: { model: '', cleanup: '' },
  checks: stepIds.map((id) => ({ id, status: 'pending', evidence: '', notes: '' })),
};
const validateRecord = (record) => validate(record, candidate, fields, stepIds);

test('accepts a pending draft and a multiline observation', () => {
  assert.equal(validateRecord(receipt), null);
  const observation = structuredClone(receipt);
  observation.device.cleanup = 'Signed out\nStopped the site';
  observation.checks[0] = { id: 'E037-1', status: 'fail', evidence: 'capture.png', notes: 'First line\nSecond line' };
  assert.equal(validateRecord(observation), null);
});

test('rejects records from another candidate', () => {
  const other = { ...receipt, candidate: { ...candidate, archiveSha256: 'b'.repeat(64) } };
  assert.equal(validateRecord(other), 'otherCandidate');
});

test('rejects unknown fields, unsupported states and reordered steps', () => {
  assert.equal(validateRecord({ ...receipt, device: { ...receipt.device, serialNumber: 'synthetic' } }), 'invalidFile');
  assert.equal(validateRecord({ ...receipt, checks: [...receipt.checks].reverse() }), 'invalidFile');
  const unsupported = structuredClone(receipt);
  unsupported.checks[0].status = 'approved';
  assert.equal(validateRecord(unsupported), 'invalidFile');
});

test('rejects unrepresentable or oversized inputs', () => {
  assert.equal(validateRecord({ ...receipt, device: { ...receipt.device, model: 'one\ntwo' } }), 'invalidFile');
  assert.equal(validateRecord({ ...receipt, device: { ...receipt.device, model: 'x'.repeat(121) } }), 'invalidFile');
});
