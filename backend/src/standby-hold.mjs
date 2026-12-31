// Suspender so o keepalived tira o endereco da loja do reserva, mas a vigilancia dele ainda o promove.
// Por isso o bloqueio e gravado no proprio reserva, na mesma conexao SSH.
const quote = value => `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

export function standbyHold(action, { token, port, reason, timeoutMinutes }) {
  if (!token) throw new Error('TRONSOFTOS_INTERNAL_TOKEN nao configurado; nao e seguro mexer na troca automatica do reserva');
  if (/[\r\n]/.test(token)) throw new Error('token interno invalido');
  const stop = action === 'stop';
  const curl = 'curl -fsS --max-time 15 -o /dev/null --config -';
  const service = `sudo -n systemctl ${stop ? 'stop' : 'start'} keepalived.service`;
  return {
    // Ao suspender, primeiro bloqueia; ao reativar, so libera depois que o keepalived voltou.
    remoteCommand: stop ? `${curl} && ${service}` : `${service} && ${curl}`,
    // O token vai pela entrada do curl, para nao aparecer na lista de processos nem no registro da acao.
    input: [
      `url = ${quote(`http://127.0.0.1:${port}/api/maintenance/failover-${stop ? 'block' : 'clear'}`)}`,
      'request = "POST"',
      `header = ${quote(`x-tronsoftos-token: ${token}`)}`,
      'header = "content-type: application/json"',
      `data = ${quote(JSON.stringify(stop ? { reason, timeoutMinutes } : { reason }))}`,
      ''
    ].join('\n')
  };
}
