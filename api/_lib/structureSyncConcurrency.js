// Limita concorrência, mantém ordem de entrada e aguarda tarefas já iniciadas
// antes de propagar uma falha. O callback de progresso é serializado.
export async function mapConcurrent(items, limit, worker, onCompleted = async () => {}) {
  if (!Number.isInteger(limit) || limit < 1) throw new Error('Limite de concorrência inválido.');
  const results = new Array(items.length);
  let next = 0;
  let completed = 0;
  let failure = null;
  let progress = Promise.resolve();
  const run = async () => {
    while (!failure && next < items.length) {
      const index = next++;
      try {
        const result = await worker(items[index], index);
        results[index] = result;
        const count = ++completed;
        progress = progress.then(() => onCompleted(result, count));
        await progress;
      } catch (error) {
        failure ||= error instanceof Error ? error : new Error(String(error));
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  if (failure) throw failure;
  return results;
}
