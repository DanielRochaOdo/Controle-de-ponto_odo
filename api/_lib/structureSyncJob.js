// O GitHub Actions executa a sincronização longa; a Vercel só solicita o job.
export const MANUAL_JOB_TARGET = 'company_job';
export const MANUAL_QUEUED = 'manual_queued';
export const MANUAL_RUNNING = 'manual_running';
export const MANUAL_QUEUE_TIMEOUT_MS = 10 * 60 * 1000;
const DISPATCH_URL = 'https://api.github.com/repos/DanielRochaOdo/Controle-de-ponto_odo/actions/workflows/flash-structure-auto-sync.yml/dispatches';
export const isUuid = (value) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export async function dispatchManualStructureJob(token, runId, fetcher = fetch) {
  if (typeof token !== 'string' || !token.trim()) {
    const error = new Error('Configure FLASH_GITHUB_DISPATCH_TOKEN na Vercel para iniciar a sincronização.');
    error.statusCode = 503;
    throw error;
  }
  if (!isUuid(runId)) throw new Error('ID de sincronização inválido.');
  let response;
  try {
    response = await fetcher(DISPATCH_URL, {
      method: 'POST', redirect: 'error',
      signal: AbortSignal.timeout(12000),
      headers: {
        Authorization: 'Bearer ' + token.trim(),
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ref: 'main', inputs: { manual_run_id: runId } }),
    });
  } catch {
    // A requisição pode ter sido recebida antes de a conexão falhar.
    // Não liberar o bloqueio: o runner só pode iniciar com o ID reservado.
    return { confirmed: false };
  }
  if (response.ok) {
    await response.body?.cancel().catch(() => {});
    return { confirmed: true };
  }
  await response.body?.cancel().catch(() => {});
  if (response.status >= 500 || response.status === 408) return { confirmed: false };
  const error = new Error('GitHub recusou a solicitação de sincronização (HTTP ' + response.status + '). Verifique a permissão Actions: Read and write e o workflow na main.');
  error.statusCode = 502;
  throw error;
}

export function matchesManualJob(settings, run, company) {
  return Boolean(settings?.is_running && !settings.is_enabled &&
    settings.progress_target === MANUAL_QUEUED &&
    settings.progress_unit === run?.id &&
    run?.status === 'running' &&
    run?.sync_target === MANUAL_JOB_TARGET &&
    !run?.source_run_id &&
    company?.id && run.company_key === company.key &&
    String(run.flash_company_id) === String(company.id) &&
    Date.parse(settings.running_started_at) === Date.parse(run.started_at));
}
