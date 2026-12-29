const CRITICAL_PERCENT = 95;
const WARNING_PERCENT = 85;
const RECOVERED_PERCENT = 80;

// Between RECOVERED and WARNING nothing opens or closes the warning, so usage
// oscillating around the limit does not open a new alert on every reading.
export function memoryAlertPolicy(prefix, memoryPercent) {
  const warning = `${prefix}_MEMORY_WARNING`;
  const critical = `${prefix}_MEMORY_CRITICAL`;
  if (typeof memoryPercent !== 'number' || !Number.isFinite(memoryPercent)) return { open: null, resolve: [] };
  if (memoryPercent >= CRITICAL_PERCENT) return { open: { type: critical, severity: 'CRITICAL', label: 'critica' }, resolve: [warning] };
  if (memoryPercent >= WARNING_PERCENT) return { open: { type: warning, severity: 'WARNING', label: 'em atencao' }, resolve: [critical] };
  if (memoryPercent >= RECOVERED_PERCENT) return { open: null, resolve: [critical] };
  return { open: null, resolve: [critical, warning] };
}
