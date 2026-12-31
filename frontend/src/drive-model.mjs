// Responde: os backups estão chegando ao Drive, há espaço e por quanto tempo ficam guardados.
// Sem rede nem DOM. Leitura ausente nunca vira "está tudo certo".
import { ageText, finiteNumber } from '../../apps/tronfire/frontend/database-view.mjs?v=0.1.162';

const rank = { ok: 0, info: 0, unknown: 1, warning: 2, critical: 3 };
const day = 86_400_000;
const isBackup = file => /\.(gbk|fbk)(\.gz)?$/i.test(file.name || '');
const time = file => Date.parse(file.modifiedAt || '');

export const sizeText = bytes => {
  const value = finiteNumber(bytes);
  if (value === null) return 'Sem leitura';
  return value >= 1e9 ? `${(value / 1e9).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} GB` : `${Math.round(value / 1e6).toLocaleString('pt-BR')} MB`;
};
const since = (at, now) => ageText(Math.max(0, (now - at) / 1000));
const days = count => `${count} ${count === 1 ? 'dia' : 'dias'}`;

// Compara os backups concluídos do servidor (com manifesto) com os nomes que já estão no Drive.
export function arrivalReading({ remoteFiles, localFiles = [], retentionDays, now }) {
  if (!remoteFiles) return { level: 'unknown', text: 'Sem leitura', detail: 'Não foi possível listar o Drive', missing: [] };
  const remote = remoteFiles.filter(isBackup);
  const names = new Set(remoteFiles.map(file => file.name));
  const done = new Set(localFiles.filter(file => /\.manifest\.json$/i.test(file.name || '')).map(file => file.name.replace(/\.manifest\.json$/i, '')));
  const missing = localFiles.filter(file => isBackup(file) && done.has(file.name) && !names.has(file.name) && time(file) > now - retentionDays * day);
  const waiting = missing.length ? now - Math.min(...missing.map(time)) : 0;
  const newest = Math.max(...remote.map(time).filter(Number.isFinite));
  if (!remote.length) return { level: 'critical', text: 'Nenhum backup no Drive', detail: 'As cópias estão só no servidor', missing };
  const detail = `Último backup no Drive: ${since(newest, now)} atrás`;
  // O envio roda de tempos em tempos: só atrasa depois de duas horas.
  if (waiting > 2 * 3600_000) return { level: waiting > day ? 'critical' : 'warning', text: 'Atrasados', detail: `${detail}. ${missing.length} ${missing.length === 1 ? 'espera' : 'esperam'} envio`, missing };
  return { level: 'ok', text: 'Sim, em dia', detail, missing };
}

export function spaceReading({ quota, remoteFiles, retentionDays, now }) {
  const total = finiteNumber(quota?.total);
  const used = finiteNumber(quota?.used);
  if (!quota?.ok || !total || used === null) return { level: 'unknown', percent: null, text: 'Sem leitura', detail: 'O Google não informou o espaço', fits: null };
  const percent = used / total * 100;
  const folder = remoteFiles ? remoteFiles.reduce((sum, file) => sum + (finiteNumber(file.size) || 0), 0) : null;
  const trash = finiteNumber(quota.raw?.trashed);
  const other = folder === null ? null : Math.max(0, used - folder - (trash || 0));
  const backups = (remoteFiles || []).filter(isBackup);
  const times = backups.map(time).filter(Number.isFinite);
  const span = times.length ? Math.max(...times) - Math.min(...times) : 0;
  // Com menos de um dia de arquivos não dá para estimar o volume diário.
  const daily = span >= day ? backups.reduce((sum, file) => sum + (finiteNumber(file.size) || 0), 0) / (span / day) : null;
  const need = daily === null ? null : daily * retentionDays + other;
  const maxDays = daily === null ? null : Math.max(0, Math.floor((total * 0.9 - other) / daily));
  const level = percent >= 97 ? 'critical' : percent >= 90 || (need !== null && need > total) ? 'warning' : 'ok';
  return {
    level, percent, folder, trash, other, total, free: finiteNumber(quota.free), daily, need, maxDays,
    fits: need === null ? null : need <= total,
    text: `${percent.toLocaleString('pt-BR', { maximumFractionDigits: 0 })}% usado`,
    detail: `${sizeText(quota.free)} livres de ${sizeText(total)}`
  };
}

export function driveSummary({ rclone = {}, quota, upload, central, centralError = false, remoteFiles, localFiles, nodeRole = 'primary', loading = false, now = Date.now() }) {
  const connected = Boolean(rclone.remote && rclone.configConfigured);
  const retentionDays = Number(rclone.remoteRetentionDays) || 3;
  const sendsHere = rclone.uploadOnlyRole === 'any' || (rclone.uploadOnlyRole || 'primary') === nodeRole;
  const arrival = arrivalReading({ remoteFiles: connected ? remoteFiles : null, localFiles, retentionDays, now });
  const space = spaceReading({ quota, remoteFiles, retentionDays, now });
  const list = [];
  const add = (id, level, title, meaning, steps, action = null) => list.push({ id, level, title, meaning, steps, action });
  const error = upload?.lastOk === false ? upload.error : null;
  const code = [quota?.ok === false ? quota.code : null, error?.code].find(value => value && value !== 'google_drive_error') || null;
  const reconnect = { tab: 'settings', label: 'Abrir Conta Google' };
  const full = code === 'google_drive_full' || (space.percent !== null && space.percent >= 97);

  if (!connected) {
    add('disconnected', 'critical', 'O Google Drive não está conectado', 'Os backups ficam só neste servidor. Se ele for perdido, os backups vão junto.',
      central?.connected ? ['A conta já foi autorizada na Central. Aguarde: ela é aplicada aqui sozinha.', 'Se não mudar em alguns minutos, conecte de novo.'] : ['Abra "Conta e regras" e clique em "Conectar conta Google".', 'Entre com a conta do cliente e autorize.', 'Volte aqui e faça um envio de teste.'], reconnect);
  } else if (code === 'google_drive_auth_expired' || (rclone.tokenStatus?.configured && !rclone.tokenStatus.hasRefreshToken)) {
    add('auth', 'critical', 'O Google não aceita mais a autorização deste servidor', 'Nenhum backup novo sobe até a conta ser reconectada. Os que já estão no Drive continuam lá.',
      ['Tenha em mãos o acesso à conta Google do cliente.', 'Em "Conta e regras", clique em "Reconectar conta Google".', 'Autorize na página do Google e faça um envio de teste.'], reconnect);
  } else if (code === 'google_drive_api_disabled') {
    add('api', 'critical', 'O acesso ao Drive está desativado no projeto do Google', 'Não é problema deste servidor nem da conta do cliente: é uma configuração da TronSoft no Google.', ['Avise a TronSoft para ativar a "Google Drive API".', 'Depois de ativar, espere alguns minutos e faça um envio de teste.']);
  } else if (code === 'google_drive_ipv6_unreachable') {
    add('network', 'warning', 'O servidor não conseguiu chegar ao Google', 'A rede da loja não completa a conexão que ele tentou (IPv6).', ['Confira se a internet da loja está funcionando.', 'Se estiver, avise o suporte: o envio precisa usar IPv4.']);
  }

  if (connected && !rclone.enabled) {
    add('disabled', 'critical', 'O envio para o Drive está desligado', 'Os backups novos ficam só neste servidor.', ['Se não foi de propósito, ligue o envio em "Conta e regras".'], { tab: 'settings', label: 'Abrir Conta e regras' });
  } else if (connected && sendsHere && upload?.scheduled === false) {
    add('timer', 'critical', 'O envio automático está parado neste servidor', 'A conta está conectada, mas nada dispara o envio. Os backups novos não sobem.', ['Avise o suporte para religar o agendamento "tronsoftos-rclone-backup.timer".', 'Depois, confira aqui se o próximo backup chegou ao Drive.']);
  }

  if (full) {
    const causes = [];
    if (space.fits === false) causes.push(space.maxDays >= 1 ? `Guardar ${days(retentionDays)} precisa de ${sizeText(space.need)}, mais do que o espaço da conta. Em "Conta e regras", reduza para até ${days(space.maxDays)}.` : `Os backups de ${days(retentionDays)} precisam de ${sizeText(space.need)}. Mesmo um dia não cabe com folga: libere ou contrate mais espaço.`);
    if (space.trash > space.total * 0.05) causes.push(`A lixeira do Drive ocupa ${sizeText(space.trash)}. Esvazie pela conta Google do cliente, depois de conferir o que há nela.`);
    if (space.other > space.total * 0.2) causes.push(`Outros arquivos da conta ocupam ${sizeText(space.other)}. Combine com o cliente o que pode sair.`);
    add('full', 'critical', 'O Google Drive está cheio', 'Os backups novos não sobem até liberar espaço.', causes.length ? causes : ['Reduza os dias guardados em "Conta e regras", ou contrate mais espaço no Google.'], { tab: 'settings', label: 'Abrir Conta e regras' });
  } else if (space.level === 'warning') {
    add('space', 'warning', space.fits === false ? `O Drive vai encher: ${days(retentionDays)} de backup não cabem na conta` : 'O Google Drive está quase cheio', space.fits === false ? `São cerca de ${sizeText(space.daily)} por dia. Para ${days(retentionDays)}, a conta precisaria de ${sizeText(space.need)} e tem ${sizeText(space.total)}.` : 'Quando encher, os backups novos param de subir.',
      [space.fits === false && space.maxDays >= 1 ? `Reduza para até ${days(space.maxDays)} em "Conta e regras".` : 'Veja abaixo o que ocupa mais: backups, lixeira ou outros arquivos.', 'Ou contrate mais espaço no Google.'], { tab: 'settings', label: 'Abrir Conta e regras' });
  }

  if (connected && rclone.enabled && sendsHere && !list.some(item => item.level === 'critical')) {
    if (upload?.lastOk === false) {
      add('failed', arrival.level === 'critical' ? 'critical' : 'warning', 'O último envio ao Drive falhou', arrival.level === 'ok' ? 'Os backups anteriores já estão no Drive. O sistema tenta de novo sozinho.' : 'Há backups que ainda estão só neste servidor.',
        ['Espere a próxima tentativa, que é automática.', 'Confira se a internet da loja está funcionando.', ...(error ? [`Se continuar, informe ao suporte esta mensagem: ${error.message}`] : ['Se continuar, avise o suporte.'])]);
    } else if (rank[arrival.level] >= 2 && !upload?.running) {
      add('late', arrival.level, arrival.missing.length ? 'Há backups que ainda não chegaram ao Drive' : 'Não há nenhum backup no Drive', 'Se este servidor for perdido agora, essas cópias vão junto.', ['Faça um envio de teste em "Conta e regras".', 'Se o teste passar e os backups não chegarem em uma hora, avise o suporte.'], { tab: 'settings', label: 'Abrir Conta e regras' });
    }
  }
  const newestLocal = Math.max(...(localFiles || []).filter(isBackup).map(time).filter(Number.isFinite));
  if (sendsHere && Number.isFinite(newestLocal) && now - newestLocal > day) add('local', 'critical', `O servidor não faz backup há ${since(newestLocal, now)}`, 'O problema está antes do Drive: não há backup novo para enviar.', ['Abra "Banco de Dados" e veja por que o backup não rodou.'], { view: 'tronfire', section: 'backups', label: 'Abrir Banco de Dados' });
  if (centralError && list.some(item => ['auth', 'disconnected'].includes(item.id))) add('central', 'warning', 'A Central não respondeu', 'A conexão com o Google passa por ela.', ['Confira a internet da loja e tente de novo em alguns minutos.']);
  list.sort((a, b) => rank[b.level] - rank[a.level]);

  const worst = list[0]?.level;
  const headline = loading ? { level: 'unknown', text: 'Verificando o Google Drive...' }
    : worst === 'critical' ? { level: 'critical', text: 'Os backups não estão protegidos no Google Drive' }
      : worst === 'warning' ? { level: 'warning', text: arrival.level === 'ok' ? 'Os backups estão no Drive, mas há algo para acertar' : 'Há algo para acertar no envio ao Drive' }
        : !sendsHere ? { level: 'info', text: 'Este servidor não envia ao Drive: quem envia é o principal' }
          : arrival.level === 'ok' && space.level === 'ok' ? { level: 'ok', text: 'Tudo certo: os backups estão chegando ao Google Drive' }
            : { level: 'unknown', text: 'Não foi possível confirmar os backups no Google Drive' };
  const oldest = Math.min(...(remoteFiles || []).filter(isBackup).map(time).filter(Number.isFinite));
  const keep = !connected || !remoteFiles ? { level: 'unknown', text: days(retentionDays), detail: connected ? 'Não foi possível listar o Drive' : 'Vale depois de conectar a conta' }
    : { level: space.fits === false ? 'warning' : 'ok', text: days(retentionDays), detail: Number.isFinite(oldest) ? `O mais antigo no Drive tem ${since(oldest, now)}. O servidor guarda as cópias dele à parte` : 'Nenhum backup guardado ainda' };
  if (!connected) for (const reading of [arrival, space]) Object.assign(reading, { text: 'Sem conta', detail: 'Conecte a conta Google' });
  return { headline, problems: list, connected, sendsHere, arrival, space, keep };
}

// O que a próxima limpeza automática apaga do Drive se a regra mudar.
export function filesBeyond(remoteFiles, retentionDays, now = Date.now()) {
  const files = (remoteFiles || []).filter(file => isBackup(file) && time(file) < now - retentionDays * day);
  return { count: files.length, bytes: files.reduce((sum, file) => sum + (finiteNumber(file.size) || 0), 0) };
}
