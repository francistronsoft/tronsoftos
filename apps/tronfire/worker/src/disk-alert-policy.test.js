import test from 'node:test';
import assert from 'node:assert/strict';
import { diskAlertPolicy } from './disk-alert-policy.js';

test('disk alert closes after space is freed', () => {
  assert.equal(diskAlertPolicy('_/firebird/data', 86).open.type, 'DISK_WARNING_/firebird/data');
  assert.deepEqual(diskAlertPolicy('', 84), { open: null, resolve: ['DISK_CRITICAL'] });
  assert.deepEqual(diskAlertPolicy('', 40), { open: null, resolve: ['DISK_CRITICAL', 'DISK_WARNING'] });
  assert.deepEqual(diskAlertPolicy('', 97).resolve, ['DISK_WARNING']);
});

test('a missing reading changes nothing', () => {
  for (const value of [null, undefined, NaN]) assert.deepEqual(diskAlertPolicy('', value), { open: null, resolve: [] });
});
