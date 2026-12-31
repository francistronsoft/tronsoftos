// Procura versao nova no GitHub sem mudar nada instalado: busca para uma referencia propria,
// que nao disputa trava com a atualizacao de verdade.
const REF = 'refs/tronsoftos/update-check';

function friendlyError(error) {
  const text = `${error?.stderr || ''} ${error?.message || ''}`;
  if (error?.killed || /timed? ?out/i.test(text)) return 'O GitHub demorou demais para responder.';
  if (/resolve host|name resolution/i.test(text)) return 'O servidor não conseguiu encontrar o GitHub. Verifique a internet e o DNS.';
  if (/connect|network|unreachable|SSL|TLS/i.test(text)) return 'O servidor não conseguiu conectar ao GitHub. Verifique a internet.';
  if (/Authentication|could not read Username|403|401/i.test(text)) return 'O GitHub recusou o acesso deste servidor.';
  return 'Não foi possível consultar o GitHub.';
}

// `git` recebe os argumentos e devolve a saida; `canCheck` evita consultar durante uma atualizacao.
export function createUpdateChecker({ git, now = () => Date.now(), minIntervalMs = 30_000 }) {
  let state = { checkedAt: null, ok: null, error: null, found: null };
  let lastAttempt = 0;
  let running = null;

  async function consult(branch) {
    try {
      await git(['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--refmap=', 'origin', `+refs/heads/${branch}:${REF}`]);
      const read = async args => (await git(args)).trim();
      const notes = await read(['show', `${REF}:novidades.json`]).then(JSON.parse).catch(() => []);
      state = {
        checkedAt: new Date(now()).toISOString(),
        ok: true,
        error: null,
        found: {
          branch,
          version: await read(['show', `${REF}:VERSION`]),
          commit: await read(['rev-parse', '--short', REF]),
          buildNumber: Number(await read(['rev-list', '--count', REF])) || null,
          behind: Number(await read(['rev-list', '--count', `HEAD..${REF}`])),
          ahead: Number(await read(['rev-list', '--count', `${REF}..HEAD`])),
          notes: Array.isArray(notes) ? notes : []
        }
      };
    } catch (error) {
      // Mantem a ultima resposta boa, mas deixa claro que a consulta de agora falhou.
      state = { ...state, ok: false, error: friendlyError(error), failedAt: new Date(now()).toISOString() };
    }
    return state;
  }

  return {
    state: () => state,
    check(branch) {
      if (running) return running;
      if (lastAttempt && now() - lastAttempt < minIntervalMs) return Promise.resolve(state);
      lastAttempt = now();
      running = consult(branch).finally(() => { running = null; });
      return running;
    }
  };
}

// Trocar de branch pode trocar ate a versao do Firebird: so em maquina de teste liberada por variavel.
export function assertUpdateBranch(requested, current, allowSwitch = false) {
  if (allowSwitch || requested === current) return;
  if (requested === 'main' && current !== 'dev') return;
  throw Object.assign(new Error(`Este servidor usa a versao "${current}" e nao pode mudar para "${requested}" pelo painel.`), { statusCode: 409 });
}

// Estado da ultima atualizacao. O arquivo diz "running" para sempre se o servidor caiu no meio.
export function lastUpdate(saved, isRunning) {
  if (!saved?.id) return null;
  const status = saved.status === 'running' && !isRunning(saved.id) ? 'interrupted' : saved.status;
  return { id: saved.id, branch: saved.branch || null, status, startedAt: saved.startedAt || null, finishedAt: saved.finishedAt || null, message: saved.message || saved.error || '' };
}
