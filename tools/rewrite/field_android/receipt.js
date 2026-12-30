'use strict';

const schema = 'astering.android-field.v1';
const statuses = ['pending', 'pass', 'fail'];
const languages = ['zh-CN', 'en'];
const candidateKeys = ['version', 'revision', 'archiveSha256', 'executableSha256'];
const evidenceLimit = 240;
const notesLimit = 1600;

function exactObject(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function within(value, limit, multiline = true) {
  return typeof value === 'string' && value.length <= limit && (multiline || !/[\r\n]/.test(value));
}

function receiptError(receipt, candidate, fields, stepIds) {
  if (!exactObject(receipt, ['schema', 'candidate', 'language', 'device', 'checks']) || receipt.schema !== schema ||
      !languages.includes(receipt.language) || !exactObject(receipt.candidate, candidateKeys)) return 'invalidFile';
  if (candidateKeys.some((key) => receipt.candidate[key] !== candidate[key])) return 'otherCandidate';
  if (!exactObject(receipt.device, fields.map(([key]) => key)) ||
      fields.some(([key, limit, multiline = false]) => !within(receipt.device[key], limit, multiline))) return 'invalidFile';
  if (!Array.isArray(receipt.checks) || receipt.checks.length !== stepIds.length ||
      !receipt.checks.every((entry, index) => exactObject(entry, ['id', 'status', 'evidence', 'notes']) &&
        entry.id === stepIds[index] && statuses.includes(entry.status) &&
        within(entry.evidence, evidenceLimit, false) && within(entry.notes, notesLimit))) return 'invalidFile';
  return null;
}
