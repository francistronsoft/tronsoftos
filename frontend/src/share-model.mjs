// Diz se a pasta compartilhada está na rede, se há espaço e como abrir. Sem rede nem DOM.
import { sizeText } from './drive-model.mjs';

const rank = { ok: 0, info: 0, unknown: 1, warning: 2, critical: 3 };

export function shareSummary(drive) {
  if (!drive) return { headline: { level: 'unknown', text: 'Não foi possível ler o compartilhamento' }, problems: [], published: null, configured: false };
  const settings = drive.settings || {};
  const configured = Boolean(settings.mountPath && settings.updatedAt);
  const share = (drive.sambaShares || []).find(item => item.name === settings.shareName) || null;
  const inConfig = drive.sharesRead === false ? null : Boolean(share?.available);
  const running = drive.service === 'active' ? true : drive.service ? false : null;
  const published = inConfig === null || running === null ? null : inConfig && running;
  // O que está de fato na rede vale mais do que a escolha salva.
  const open = share ? share.authMode === 'public' : settings.sambaAuthMode === 'public';
  const wanted = settings.enabled && settings.sambaEnabled;
  const mount = drive.selectedMount;
  const problems = [];
  const add = (id, level, title, meaning, steps, tab = 'settings') => problems.push({ id, level, title, meaning, steps, action: tab ? { tab, label: 'Abrir Configurar' } : null });

  if (configured && (wanted || inConfig) && !mount) add('disk', 'critical', 'O disco da pasta não foi encontrado', 'Os arquivos ficam inacessíveis. Se alguém gravar agora, pode ir para o disco do sistema.', ['Verifique se o HD está ligado e conectado ao servidor.', 'Se o disco foi trocado, escolha o novo em "Configurar".', 'Se ele não voltar, avise o suporte antes de gravar qualquer coisa.']);
  if (inConfig && running === false) add('service', 'critical', 'O serviço de compartilhamento está parado', 'Nenhum computador consegue abrir a pasta.', ['Em "Configurar", clique em "Salvar e publicar": isso liga o serviço de novo.', 'Se não resolver, avise o suporte.']);
  if (configured && wanted && mount && inConfig === false) add('missing', 'warning', 'A pasta deveria estar na rede, mas não está', 'A configuração salva não chegou ao serviço de compartilhamento.', ['Em "Configurar", clique em "Salvar e publicar".']);
  if (inConfig && open) add('public', 'warning', 'Qualquer pessoa na rede pode ler e apagar os arquivos', 'A pasta está sem senha. Um computador com vírus também consegue alterar tudo.', ['Em "Configurar", escolha "Com senha" e crie um usuário.', 'Nos computadores, abra a pasta de novo e informe o usuário e a senha.']);
  if (mount && mount.percentUsed >= 85) add('space', mount.percentUsed >= 95 ? 'critical' : 'warning', `O disco da pasta está ${mount.percentUsed}% cheio`, mount.warning ? 'Este disco também guarda o banco ou os backups. Se encher, a loja pode parar.' : 'Quando encher, ninguém consegue gravar na pasta.', ['Apague da pasta o que não é mais usado.', 'Se não for suficiente, use um HD maior.'], null);
  if (inConfig && mount?.warning) add('shared-disk', 'warning', 'A pasta divide o disco com o sistema, o banco ou os backups', 'Se os arquivos encherem o disco, o Firebird e os backups também param.', ['Prefira um HD só para os arquivos.', 'Enquanto isso, acompanhe o espaço livre.']);
  problems.sort((a, b) => rank[b.level] - rank[a.level]);

  const worst = problems[0]?.level;
  const headline = worst === 'critical' ? { level: 'critical', text: 'A pasta compartilhada tem um problema que precisa de ação' }
    : published === null && (configured || inConfig === null) ? { level: 'unknown', text: 'Não foi possível confirmar se a pasta está na rede' }
      : published ? { level: worst || 'ok', text: worst ? 'A pasta está na rede, mas há algo para acertar' : 'A pasta está na rede e funcionando' }
        : worst ? { level: 'warning', text: 'A pasta não está na rede' }
          : { level: 'info', text: configured ? 'O compartilhamento está desligado' : 'Nenhuma pasta compartilhada neste servidor' };
  return { headline, problems, published, configured, open, share, addresses: (drive.addresses || []).map(address => `\\\\${address}\\${settings.shareName}`), space: mount ? { level: mount.percentUsed >= 95 ? 'critical' : mount.percentUsed >= 85 ? 'warning' : 'ok', text: `${sizeText(mount.free)} livres`, detail: `${mount.percentUsed}% usado de ${sizeText(mount.total)}, em ${mount.target}` } : { level: 'unknown', text: 'Sem leitura', detail: configured ? 'O disco não foi encontrado' : 'Nenhum disco escolhido' } };
}

// O que precisa de confirmação ao salvar, comparado ao que está em uso.
export function saveRisk(settings = {}, values, published) {
  const moved = Boolean(settings.updatedAt) && (settings.mountPath !== values.mountPath || settings.directoryName !== values.directoryName);
  if (moved) return { word: 'TROCAR PASTA', text: 'Os arquivos da pasta atual continuam nela e não são copiados para a nova.' };
  if (values.sambaAuthMode === 'public' && (settings.sambaAuthMode !== 'public' || !published)) return { word: 'SEM SENHA', text: 'Qualquer computador da rede poderá ler, alterar e apagar os arquivos.' };
  if (published && settings.shareName !== values.shareName) return { word: 'TROCAR NOME', text: 'Os atalhos já criados nos computadores deixam de funcionar.' };
  return null;
}
