import { getFlashConfigurationError } from '../api/_lib/flash.js';
import { getFlashCompanies } from '../api/_lib/flashCompanies.js';
import { clearedProgress, readStructureSyncSettings, recoverExpiredStructureLock } from '../api/_lib/structureSyncLock.js';
import { isUuid, matchesManualJob, MANUAL_JOB_TARGET, MANUAL_QUEUED, MANUAL_RUNNING } from '../api/_lib/structureSyncJob.js';
import { createStructureRun, completeStructureRun, failStructureRun, syncFlashStructureCompany } from '../api/sync-flash-structure.js';

export async function runManualCompanySync(supabase, runId) {
  if (!isUuid(runId)) throw new Error('ID de execução manual inválido.');
  const { data: run, error: runError } = await supabase.from('flash_structure_sync_runs')
    .select('id,user_id,status,sync_target,company_key,flash_company_id,started_at,source_run_id')
    .eq('id', runId).maybeSingle();
  if (runError) throw runError;
  const company = getFlashCompanies().find((item) => item.key === run?.company_key);
  const settings = await recoverExpiredStructureLock(supabase, await readStructureSyncSettings(supabase));
  if (!matchesManualJob(settings, run, company)) {
    console.log('Solicitação inexistente, expirada, já iniciada ou empresa divergente; nenhuma sincronização executada.');
    return;
  }

  const { data: claimed, error: claimError } = await supabase.from('flash_structure_sync_settings')
    .update({ progress_target: MANUAL_RUNNING, updated_at: new Date().toISOString() })
    .eq('id', 1).eq('is_running', true).eq('is_enabled', false)
    .eq('running_started_at', settings.running_started_at).eq('progress_unit', runId)
    .eq('progress_target', MANUAL_QUEUED).select('id').maybeSingle();
  if (claimError) throw claimError;
  if (!claimed) return;

  let childRunId = null;
  try {
    const configurationError = getFlashConfigurationError();
    if (configurationError) throw new Error(configurationError);
    const { data: profile, error: profileError } = await supabase.from('user_profiles')
      .select('role').eq('user_id', run.user_id).maybeSingle();
    if (profileError) throw profileError;
    if (profile?.role !== 'admin') throw new Error('O solicitante não é mais administrador.');

    const result = await syncFlashStructureCompany({
      supabase, userId: run.user_id, company,
      onTargetStart: async (target) => {
        const { error } = await supabase.from('flash_structure_sync_runs').update({
          current_stage: 'Sincronizando ' + target,
          progress_updated_at: new Date().toISOString(),
        }).eq('id', runId);
        if (error) throw error;
        childRunId = await createStructureRun({ supabase, userId: run.user_id, company, target });
        console.log('Iniciando etapa: ' + target);
        return childRunId;
      },
      onTargetComplete: async (target, result, id) => {
        await completeStructureRun({ supabase, runId: id, target, result });
        childRunId = null;
        console.log('Etapa concluída: ' + target);
      },
    });
    await completeStructureRun({ supabase, runId, target: MANUAL_JOB_TARGET, result });
    console.log(`Sincronização concluída: ${result.employeesProcessed} funcionários, ${result.departmentsProcessed} departamentos, ${result.allocationsProcessed} horários, ${result.warningCount} avisos.`);
  } catch (error) {
    await Promise.allSettled([
      failStructureRun(supabase, childRunId, error?.message),
      failStructureRun(supabase, runId, error?.message),
    ]);
    // Evita imprimir payloads ou dados pessoais nos logs públicos do GitHub.
    throw new Error('Sincronização manual interrompida. Consulte o histórico da empresa.');
  } finally {
    const { error } = await supabase.from('flash_structure_sync_settings')
      .update({ is_running: false, running_started_at: null, ...clearedProgress, updated_at: new Date().toISOString() })
      .eq('id', 1).eq('running_started_at', settings.running_started_at)
      .eq('progress_target', MANUAL_RUNNING).eq('progress_unit', runId);
    if (error) throw new Error('Falha ao liberar o bloqueio da sincronização manual.');
  }
}
