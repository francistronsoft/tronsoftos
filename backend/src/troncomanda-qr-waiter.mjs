const loginKey = 'servidor_login_garcom';
const passwordKey = 'servidor_senha_garcom';

function parseQrEnv(text) {
  const env = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('#')) continue;
    const [key, value] = line.split('=');
    env[key.trim()] = value?.trim() || '';
  }
  return env;
}

export function publicQrWaiterSettings(env) {
  const login = String(env[loginKey] || '');
  const passwordConfigured = Boolean(env[passwordKey]);
  return { enabled: Boolean(login && passwordConfigured), login, passwordConfigured };
}

export function renderQrWaiterUpdate(existing, body = {}) {
  const previous = parseQrEnv(existing);
  const current = publicQrWaiterSettings(previous);
  const enabled = body.enabled === undefined ? current.enabled : body.enabled;
  if (typeof enabled !== 'boolean') throw Object.assign(new Error('Informe se o garcom automatico deve ficar habilitado.'), { statusCode: 400 });
  const login = enabled ? String(body.login ?? current.login).trim() : '';
  const suppliedPassword = String(body.password ?? '');
  const password = enabled ? suppliedPassword || previous[passwordKey] || '' : '';
  if (enabled && (!login || !password)) throw Object.assign(new Error('Informe o login e a senha do garcom cadastrado no ERP.'), { statusCode: 400 });
  // The QR frontend reads raw key=value lines; it does not parse dotenv quoting.
  if (login.length > 128 || password.length > 256 || /[=\x00-\x1f\x7f]/.test(login + password) || password !== password.trim()) {
    throw Object.assign(new Error('Credencial contem caracteres nao suportados pelo QR atual.'), { statusCode: 400 });
  }
  const pending = new Map([[loginKey, login], [passwordKey, password]]);
  const keys = new Set(pending.keys());
  const lines = existing.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  const result = [];
  for (const line of lines) {
    const key = line.includes('=') ? line.slice(0, line.indexOf('=')).trim() : '';
    if (!keys.has(key)) result.push(line);
    else if (pending.has(key)) {
      result.push(`${key}=${pending.get(key)}`);
      pending.delete(key);
    }
  }
  for (const [key, value] of pending) result.push(`${key}=${value}`);
  const content = `${result.join('\n')}\n`;
  return { content, changed: content !== existing, settings: publicQrWaiterSettings({ [loginKey]: login, [passwordKey]: password }) };
}
