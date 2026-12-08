import test from 'node:test';
import assert from 'node:assert/strict';
import { isExpiredStructureLock, recoverExpiredStructureLock, MANUAL_LOCK_TIMEOUT_MS, AUTO_LOCK_TIMEOUT_MS } from './structureSyncLock.js';

import { MANUAL_QUEUED, MANUAL_RUNNING, MANUAL_QUEUE_TIMEOUT_MS } from './structureSyncJob.js';

const now = Date.parse('2026-12-08T15:00:00Z');
const state = (age, enabled = false) => ({ is_enabled: enabled, is_running: true, running_started_at: new Date(now - age).toISOString() });

test('manual expira apenas após o limite de execução mais margem', () => {
  assert.equal(isExpiredStructureLock(state(MANUAL_LOCK_TIMEOUT_MS - 1), now), false);
  assert.equal(isExpiredStructureLock(state(MANUAL_LOCK_TIMEOUT_MS), now), true);
  assert.equal(isExpiredStructureLock({ ...state(MANUAL_LOCK_TIMEOUT_MS), is_running: false }, now), false);
  assert.equal(isExpiredStructureLock({ ...state(MANUAL_LOCK_TIMEOUT_MS), running_started_at: null }, now), false);
});

test('automática mantém a janela maior e não expira como manual', () => {
  assert.equal(isExpiredStructureLock(state(MANUAL_LOCK_TIMEOUT_MS, true), now), false);
  assert.equal(isExpiredStructureLock(state(AUTO_LOCK_TIMEOUT_MS - 1, true), now), false);
  assert.equal(isExpiredStructureLock(state(AUTO_LOCK_TIMEOUT_MS, true), now), true);
});

test('recuperação nunca modifica bloqueio ainda válido', async () => {
  const current = state(5000);
  assert.equal(await recoverExpiredStructureLock({ from() { throw Error('não deve escrever'); } }, current, now), current);
});

test('recuperação usa compare-and-set e não libera uma execução nova', async () => {
  const expired = state(MANUAL_LOCK_TIMEOUT_MS + 1000);
  const fresh = state(1000);
  const conditions = [];
  let writes = 0;
  const supabase = { from(table) {
    assert.equal(table, 'flash_structure_sync_settings');
    return {
      update() { writes++; return this; },
      eq(key, value) { conditions.push([key, value]); return this; },
      is(key, value) { conditions.push([key, value]); return this; },
      select() { return this; },
      async maybeSingle() { return { data: null, error: null }; },
      async single() { return { data: fresh, error: null }; },
    };
  } };
  assert.equal(await recoverExpiredStructureLock(supabase, expired, now), fresh);
  assert.equal(writes, 1);
  assert.ok(conditions.some(([key, value]) => key === 'running_started_at' && value === expired.running_started_at));
});

test('expiração manual limpa progresso e registra somente os históricos do intervalo antigo', async () => {
  const expired = state(MANUAL_LOCK_TIMEOUT_MS + 1000);
  const free = { ...expired, is_running: false, running_started_at: null };
  const updates = [], filters = [];
  const supabase = { from(table) {
    return {
      update(values) { updates.push([table, values]); return this; },
      eq(key, value) { filters.push([table, key, value]); return this; },
      is(key, value) { filters.push([table, key, value]); return this; },
      gte(key, value) { filters.push([table, key, value]); return this; },
      async lte(key, value) { filters.push([table, key, value]); return { error: null }; },
      select() { return this; },
      async maybeSingle() { return { data: { id: 1 }, error: null }; },
      async single() { return { data: free, error: null }; },
    };
  } };
  assert.equal(await recoverExpiredStructureLock(supabase, expired, now), free);
  assert.equal(updates[0][1].is_running, false);
  assert.equal(updates[0][1].progress_target, null);
  assert.equal(updates[1][1].status, 'failed');
  assert.ok(filters.some(([table, key, value]) => table === 'flash_structure_sync_runs' && key === 'started_at' && value === expired.running_started_at));
});

test('job manual no GitHub não expira no limite curto da Vercel', () => {
  assert.equal(isExpiredStructureLock({ ...state(MANUAL_LOCK_TIMEOUT_MS), progress_target: MANUAL_RUNNING }, now), false);
  assert.equal(isExpiredStructureLock({ ...state(AUTO_LOCK_TIMEOUT_MS), progress_target: MANUAL_RUNNING }, now), true);
  assert.equal(isExpiredStructureLock({ ...state(MANUAL_QUEUE_TIMEOUT_MS - 1), progress_target: MANUAL_QUEUED }, now), false);
  assert.equal(isExpiredStructureLock({ ...state(MANUAL_QUEUE_TIMEOUT_MS), progress_target: MANUAL_QUEUED }, now), true);
});
