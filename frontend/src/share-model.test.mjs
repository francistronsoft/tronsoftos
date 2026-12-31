import test from 'node:test';
import assert from 'node:assert/strict';
import { saveRisk, shareSummary } from './share-model.mjs';

const settings = { enabled: true, sambaEnabled: true, shareName: 'arquivos', mountPath: '/dados', directoryName: 'drive', sambaAuthMode: 'protected', updatedAt: 'x' };
const good = { settings, service: 'active', sharesRead: true, addresses: ['192.168.0.10'], sambaShares: [{ name: 'arquivos', available: true, authMode: 'protected' }], selectedMount: { target: '/dados', percentUsed: 40, free: 6e9, total: 1e10 } };
const ids = drive => shareSummary(drive).problems.map(item => item.id);

test('pasta em ordem mostra o endereco do Windows', () => {
  const result = shareSummary(good);
  assert.equal(result.headline.level, 'ok');
  assert.deepEqual(result.addresses, ['\\\\192.168.0.10\\arquivos']);
});

test('sem leitura nao vira certo nem desligado', () => {
  assert.equal(shareSummary(null).headline.level, 'unknown');
  assert.equal(shareSummary({ ...good, service: null }).headline.level, 'unknown');
  assert.equal(shareSummary({ ...good, sharesRead: false, sambaShares: [] }).published, null);
});

test('cada falha aparece com a causa', () => {
  assert.deepEqual(ids({ ...good, selectedMount: null }), ['disk']);
  assert.deepEqual(ids({ ...good, service: 'inactive' }), ['service']);
  assert.deepEqual(ids({ ...good, sambaShares: [] }), ['missing']);
  assert.deepEqual(ids({ ...good, selectedMount: { ...good.selectedMount, percentUsed: 96, warning: 'x' } }), ['space', 'shared-disk']);
});

test('desligado na tela mas ainda na rede e mostrado como publicado', () => {
  const result = shareSummary({ ...good, settings: { ...settings, enabled: false }, sambaShares: [{ name: 'arquivos', available: true, authMode: 'public' }] });
  assert.equal(result.published, true);
  assert.deepEqual(result.problems.map(item => item.id), ['public']);
  assert.equal(shareSummary({ ...good, settings: { ...settings, enabled: false, sambaEnabled: false }, sambaShares: [] }).headline.level, 'info');
});

test('so mudancas de risco pedem confirmacao', () => {
  assert.equal(saveRisk(settings, settings, true), null);
  assert.equal(saveRisk(settings, { ...settings, directoryName: 'nova' }, true).word, 'TROCAR PASTA');
  assert.equal(saveRisk(settings, { ...settings, sambaAuthMode: 'public' }, true).word, 'SEM SENHA');
  assert.equal(saveRisk({}, { ...settings }, false), null);
});
