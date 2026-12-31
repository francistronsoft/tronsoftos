// Total lido e gravado nos discos do servidor desde que ele ligou, a partir de /proc/diskstats.
// Conta so o disco inteiro: particoes, LVM, RAID por software e loop repetiriam os mesmos bytes.
const wholeDisk = /^(?:[shv]d[a-z]+|xvd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/;

export function parseDiskStats(text = '') {
  const total = { readBytes: 0n, writeBytes: 0n };
  let found = false;
  for (const line of String(text).split('\n')) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 10 || !wholeDisk.test(fields[2]) || !/^\d+$/.test(fields[5]) || !/^\d+$/.test(fields[9])) continue;
    found = true;
    // O kernel sempre informa em setores de 512 bytes.
    total.readBytes += BigInt(fields[5]) * 512n;
    total.writeBytes += BigInt(fields[9]) * 512n;
  }
  return found ? total : null;
}
