import fs from 'node:fs';
import path from 'node:path';

// Versao do Firebird do host. O instalador do 5 grava TRONSOFTOS_VERSION.
export function firebirdVersion(root = '/usr/local/firebird') {
  if (!fs.existsSync(path.join(root, 'bin/firebird'))) return '2.5.9';
  try {
    return fs.readFileSync(path.join(root, 'TRONSOFTOS_VERSION'), 'utf8').trim() || '5.0';
  } catch {
    return '5.0';
  }
}
