const CRITICAL_PERCENT = 95;
const WARNING_PERCENT = 85;
const RECOVERED_PERCENT = 83;

// Same idea as memoryAlertPolicy: a small gap avoids opening and closing around the limit.
export function diskAlertPolicy(suffix, usedPercent) {
  const warning = `DISK_WARNING${suffix}`;
  const critical = `DISK_CRITICAL${suffix}`;
  if (typeof usedPercent !== 'number' || !Number.isFinite(usedPercent)) return { open: null, resolve: [] };
  if (usedPercent >= CRITICAL_PERCENT) return { open: { type: critical, severity: 'CRITICAL', label: 'critico' }, resolve: [warning] };
  if (usedPercent >= WARNING_PERCENT) return { open: { type: warning, severity: 'WARNING', label: 'em atencao' }, resolve: [critical] };
  if (usedPercent >= RECOVERED_PERCENT) return { open: null, resolve: [critical] };
  return { open: null, resolve: [critical, warning] };
}
