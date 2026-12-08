import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchManualStructureJob, matchesManualJob, MANUAL_QUEUED, MANUAL_RUNNING, MANUAL_JOB_TARGET } from './structureSyncJob.js';
const runId = '12345678-1234-4234-9234-123456789abc';

test('dispatch envia só o ID do job, ao workflow fixo na main', async () => {
  const result = await dispatchManualStructureJob('test-only', runId, async (url, options) => {
    assert.match(url, /DanielRochaOdo\/Controle-de-ponto_odo\/actions\/workflows\/flash-structure-auto-sync.yml\/dispatches$/);
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), { ref: 'main', inputs: { manual_run_id: runId } });
    return new Response(null, { status: 204 });
  });
  assert.deepEqual(result, { confirmed: true });
});

test('falha de rede não libera uma solicitação possivelmente recebida', async () => {
  const result = await dispatchManualStructureJob('test-only', runId, async () => { throw new Error('network'); });
  assert.equal(result.confirmed, false);
  assert.equal((await dispatchManualStructureJob('test-only', runId, async () => new Response(null, { status: 503 }))).confirmed, false);
});

test('permissão inválida e ausência de token falham sem imprimir o token', async () => {
  await assert.rejects(dispatchManualStructureJob('test-only', runId, async () => new Response(null, { status: 403 })), /HTTP 403/);
  await assert.rejects(dispatchManualStructureJob('', runId, async () => { throw new Error('não deveria chamar'); }), /FLASH_GITHUB_DISPATCH_TOKEN/);
});

test('runner só pode iniciar a solicitação reservada, uma única vez, para a empresa correta', () => {
  const started = '2026-12-08T15:00:00.000Z';
  const settings = { is_running: true, is_enabled: false, running_started_at: started, progress_target: MANUAL_QUEUED, progress_unit: runId };
  const run = { id: runId, status: 'running', sync_target: MANUAL_JOB_TARGET, company_key: 'one', flash_company_id: 'company', started_at: started };
  const company = { key: 'one', id: 'company' };
  assert.equal(matchesManualJob(settings, run, company), true);
  assert.equal(matchesManualJob({ ...settings, progress_target: MANUAL_RUNNING }, run, company), false);
  assert.equal(matchesManualJob({ ...settings, is_enabled: true }, run, company), false);
  assert.equal(matchesManualJob({ ...settings, progress_unit: 'different' }, run, company), false);
  assert.equal(matchesManualJob(settings, run, { ...company, id: 'other' }), false);
  assert.equal(matchesManualJob(settings, { ...run, status: 'failed' }, company), false);
});
