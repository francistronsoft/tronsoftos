import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDiskStats } from './disk-io.js';

test('adds whole disks once and ignores partitions and virtual devices', () => {
  const stats = parseDiskStats(`   8       0 sda 224962 32766 36709318 1285365 3335111 959560 561902136 47056511 0 1 1
   8       1 sda1 224403 31989 36693338 1281877 3335086 957931 561888904 47055747 0 1 1
 259       0 nvme0n1 1 0 10 1 1 0 20 1 0 1 1
 259       1 nvme0n1p1 1 0 10 1 1 0 20 1 0 1 1
 253       0 dm-0 1 0 999 1 1 0 999 1 0 1 1
   7       0 loop0 1 0 999 1 1 0 999 1 0 1 1`);
  assert.equal(stats.readBytes, (36709318n + 10n) * 512n);
  assert.equal(stats.writeBytes, (561902136n + 20n) * 512n);
});

test('without a disk the reading is missing, not zero', () => {
  assert.equal(parseDiskStats(''), null);
  assert.equal(parseDiskStats('   7 0 loop0 1 0 9 1 1 0 9 1 0 1 1'), null);
});
