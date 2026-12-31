import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeTransactionHolders, parseTransactionHolders, pinnedTransaction, transactionHoldersSql } from './transaction-holders.js';

const line = (tid, att, address, process, age, iso, ro, oat, changes) =>
  `TRONTRA|${tid}|${att}|SYSDBA|${address}|${process}|77|2026-12-25 10:00:00.0000|2026-12-25 10:00:01.0000|${age}|${iso}|${ro}|${oat}|0|${changes}   `;

test('identifies the oldest holder and the gap left after closing it', () => {
  const out = parseTransactionHolders([
    '', 'TRONGAP|1000|1001|1001|407000|0  ',
    line(1001, 10, '192.168.0.5/1', 'C:\\Tron\\Retaguarda.exe', 400000, 1, 0, 1001, 0),
    line(297000, 11, '192.168.0.5/2', 'C:\\Tron\\TSNFCe.exe', 60000, 2, 0, 1001, 3),
    line(406990, 12, '192.168.0.7/2', 'C:\\Tron\\KDS.exe', 5, 2, 1, 1001, 0)
  ].join('\n'));
  const result = analyzeTransactionHolders(out);
  assert.equal(result.gap, 406000);
  assert.equal(result.heldGap, 405999);
  assert.equal(result.sweepableGap, 1);
  assert.deepEqual(result.holders.map(item => item.attachmentId), [10, 11]);
  assert.equal(result.holders[0].gapAfterClosing, 110000);
  assert.equal(result.holders[1].gapAfterClosing, 0);
  assert.equal(result.holders[1].changes, 3);
});

test('a gap without holders is left for the sweep', () => {
  const result = analyzeTransactionHolders(parseTransactionHolders('TRONGAP|1000|599999|599999|600000|0'));
  assert.equal(result.gap, 599000);
  assert.equal(result.heldGap, 0);
  assert.equal(result.sweepableGap, 599000);
  assert.deepEqual(result.holders, []);
});

test('a missing reading is unknown, never zero', () => {
  const result = analyzeTransactionHolders(parseTransactionHolders('isql: erro'));
  assert.equal(result.gap, null);
  assert.equal(result.heldGap, null);
  assert.equal(result.sweepableGap, null);
});

test('isolation decides what a transaction pins', () => {
  const base = { transactionId: 500, oldestActive: 100 };
  assert.equal(pinnedTransaction({ ...base, isolationMode: 1, readOnly: false }), 100);
  assert.equal(pinnedTransaction({ ...base, isolationMode: 1, readOnly: true }), 100);
  assert.equal(pinnedTransaction({ ...base, isolationMode: 2, readOnly: false }), 500);
  assert.equal(pinnedTransaction({ ...base, isolationMode: 2, readOnly: true }), null);
});

test('the query only reads', () => {
  assert.doesNotMatch(transactionHoldersSql, /\b(DELETE|UPDATE|INSERT INTO|ALTER|DROP)\b/);
});
