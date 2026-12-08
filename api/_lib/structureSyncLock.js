import { MANUAL_QUEUED, MANUAL_RUNNING, MANUAL_QUEUE_TIMEOUT_MS } from './structureSyncJob.js';

// Hobby Vercel: uma função Node.js pode durar até 300 s.
// Margem adicional de um minuto antes de recuperar uma execução manual.
export const MANUAL_LOCK_TIMEOUT_MS = 6 * 60 * 1000;
// A rotina GitHub Actions tem timeout de 180 minutos.
export const AUTO_LOCK_TIMEOUT_MS = 4 * 60 * 60 * 1000;
const SETTINGS_COLUMNS = 'is_enabled,is_running,last_updated_at,running_started_at,progress_company_name,progress_target,progress_current,progress_total,progress_unit';
export const clearedProgress = {
  progress_company_name: null, progress_target: null, progress_current: null,
  progress_total: null, progress_unit: null,
};

export function isExpiredStructureLock(settings, now = Date.now()) {
  if (!settings?.is_running || !settings.running_started_at) return false;
  const started = Date.parse(settings.running_started_at);
  if (!Number.isFinite(started)) return false;
  const limit = settings.is_enabled || settings.progress_target === MANUAL_RUNNING
    ? AUTO_LOCK_TIMEOUT_MS
    : settings.progress_target === MANUAL_QUEUED ? MANUAL_QUEUE_TIMEOUT_MS : MANUAL_LOCK_TIMEOUT_MS;
  return now - started >= limit;
}

export async function readStructureSyncSettings(supabase) {
  const { data, error } = await supabase.from('flash_structure_sync_settings')
    .select(SETTINGS_COLUMNS).eq('id', 1).single();
  if (error) throw error;
  return data;
}

export async function recoverExpiredStructureLock(supabase, settings, now = Date.now()) {
  if (!isExpiredStructureLock(settings, now)) return settings;

  // Compare-and-set: não liberar o bloqueio de uma execução diferente.
  const finishedAt = new Date(now).toISOString();
  const query = supabase.from('flash_structure_sync_settings')
    .update({ is_running: false, running_started_at: null, ...clearedProgress, updated_at: finishedAt })
    .eq('id', 1).eq('is_running', true).eq('is_enabled', settings.is_enabled)
    .eq('running_started_at', settings.running_started_at);
  // O runner pode mudar de 'queued' para 'running' entre leitura e recuperação.
  // Não liberar um job que acabou de iniciar.
  const guarded = settings.progress_target == null
    ? query.is('progress_target', null)
    : query.eq('progress_target', settings.progress_target);
  const { data, error } = await guarded.select('id').maybeSingle();
  if (error) throw error;

  if (data && !settings.is_enabled) {
    // Apenas históricos da execução expirada; uma nova execução não entra
    // neste intervalo (mesmo que adquira o bloqueio logo após a liberação).
    const timeout = settings.progress_target === MANUAL_RUNNING ? AUTO_LOCK_TIMEOUT_MS
      : settings.progress_target === MANUAL_QUEUED ? MANUAL_QUEUE_TIMEOUT_MS : MANUAL_LOCK_TIMEOUT_MS;
    const end = new Date(Date.parse(settings.running_started_at) + timeout - 1000).toISOString();
    const { error: historyError } = await supabase.from('flash_structure_sync_runs')
      .update({
        status: 'failed', current_stage: 'Execução interrompida: tempo limite',
        error_message: settings.progress_target === MANUAL_QUEUED
          ? 'O GitHub Actions não iniciou a execução no prazo. Verifique o workflow e tente novamente.'
          : 'A execução anterior ultrapassou o tempo limite. Execute a sincronização novamente.',
        finished_at: finishedAt, progress_updated_at: finishedAt,
      })
      .eq('status', 'running').gte('started_at', settings.running_started_at).lte('started_at', end);
    if (historyError) console.error('Falha ao registrar execução Flash expirada:', historyError.message);
  }
  // Relê inclusive se outra requisição recuperou ou adquiriu o bloqueio.
  return readStructureSyncSettings(supabase);
}
