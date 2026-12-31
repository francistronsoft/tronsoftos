import fs from 'node:fs';

const CHUNK_BYTES = 64 * 1024;

// Sondas que deram certo rodam varias vezes por minuto e nao ajudam a investigar nada.
// Falhas, lentidao, backup, sweep, validacao e acoes pedidas pelo painel continuam registrados.
export function isRoutineEvent(type, details = {}) {
  // O sync de HA grava inicio e fim a cada 3 minutos; o aviso de disparo so repete o inicio.
  if (type === 'FIREBIRD_MONITOR_REUSED' || type === 'HA_SYNC_AUTO_TRIGGERED') return true;
  if (type === 'FIREBIRD_MONITOR_COMPLETED') return details.ok === true && !details.timedOut && !details.slowFailures;
  if (type === 'FIREBIRD_HOST_SCRIPT_EXECUTED') {
    return details.operationClass === 'monitor' || (details.operationClass === 'manual' && details.origin === 'legacy');
  }
  return false;
}

// Le do fim para o inicio, sem carregar o arquivo inteiro. `accept` escolhe o que devolver;
// `scan` limita quantas linhas sao examinadas.
function readTail(file, limit, accept = () => true, scan = { left: Infinity }) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return [];
  }
  try {
    const events = [];
    let position = fs.fstatSync(fd).size;
    let rest = Buffer.alloc(0);
    while (position > 0 && events.length < limit && scan.left > 0) {
      const length = Math.min(CHUNK_BYTES, position);
      position -= length;
      const chunk = Buffer.alloc(length);
      fs.readSync(fd, chunk, 0, length, position);
      const data = Buffer.concat([chunk, rest]);
      // A primeira linha do bloco pode estar cortada: fica para o proximo.
      const start = position > 0 ? data.indexOf(10) + 1 : 0;
      if (position > 0 && start === 0) {
        rest = data;
        continue;
      }
      rest = data.subarray(0, start);
      const lines = data.subarray(start).toString('utf8').split('\n');
      for (let i = lines.length - 1; i >= 0 && events.length < limit && scan.left > 0; i -= 1) {
        if (!lines[i].trim()) continue;
        scan.left -= 1;
        try {
          const event = JSON.parse(lines[i]);
          if (accept(event)) events.push(event);
        } catch {
          // Linha danificada (queda de energia, por exemplo): ignora so ela.
        }
      }
    }
    return events;
  } finally {
    fs.closeSync(fd);
  }
}

function firstEventAt(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buffer = Buffer.alloc(CHUNK_BYTES);
    const text = buffer.toString('utf8', 0, fs.readSync(fd, buffer, 0, CHUNK_BYTES, 0));
    const time = Date.parse(/"createdAt":"([^"]+)"/.exec(text)?.[1] || '');
    return Number.isFinite(time) ? time : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// Guarda o arquivo atual e um anterior. Troca ao passar do tamanho ou da idade.
export function createEventLog({ file, maxBytes = 20 * 1024 * 1024, maxAgeMs = 90 * 24 * 60 * 60_000, now = Date.now }) {
  const previous = `${file}.1`;
  let startedAt;

  function rotateIfNeeded() {
    let size = 0;
    try {
      size = fs.statSync(file).size;
    } catch {
      // Ainda nao existe.
    }
    if (!size) {
      startedAt = now();
      return;
    }
    if (startedAt === undefined) startedAt = firstEventAt(file) ?? now();
    if (size < maxBytes && now() - startedAt < maxAgeMs) return;
    try {
      fs.renameSync(file, previous);
      startedAt = now();
    } catch (err) {
      // Sem conseguir trocar, continua gravando: perder o evento seria pior.
      console.error(`Nao foi possivel trocar o registro de eventos: ${err.message}`);
    }
  }

  return {
    append(event) {
      rotateIfNeeded();
      fs.appendFileSync(file, `${JSON.stringify(event)}\n`, { mode: 0o600 });
    },
    read(limit = 100) {
      const wanted = Math.min(Math.max(Math.trunc(Number(limit)) || 100, 1), 5000);
      const events = readTail(file, wanted);
      return events.length < wanted ? events.concat(readTail(previous, wanted - events.length)) : events;
    },
    // Os mais novos que passam em `accept`, examinando no maximo `scanLimit` linhas.
    find(accept, limit = 200, scanLimit = 40_000) {
      const scan = { left: scanLimit };
      const events = readTail(file, limit, accept, scan);
      return events.length < limit ? events.concat(readTail(previous, limit - events.length, accept, scan)) : events;
    }
  };
}
