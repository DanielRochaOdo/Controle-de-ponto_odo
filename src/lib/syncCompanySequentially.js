// Cada etapa usa a API individual existente e tem seu próprio tempo limite.
export async function syncCompanySequentially(companyKey, sync, onStart = async () => {}, onComplete = async () => {}) {
  const result = { employeesProcessed: 0, departmentsProcessed: 0, allocationsProcessed: 0, warningCount: 0 };
  const fields = { departments: 'departmentsProcessed', employees: 'employeesProcessed', schedules: 'allocationsProcessed' };
  const labels = { departments: 'Departamentos', employees: 'Funcionários', schedules: 'Horários / escalas' };
  const completed = [];
  for (const target of ['departments', 'employees', 'schedules']) {
    await onStart(target);
    let response;
    try {
      response = await sync(companyKey, target);
      if (!response?.success) throw new Error('Resposta sem confirmação de sucesso.');
    } catch (error) {
      throw new Error(labels[target] + ': ' + (error?.message || 'Falha na sincronização.') + (completed.length ? ' Etapas concluídas: ' + completed.join(', ') + '.' : ''), { cause: error });
    }
    result[fields[target]] = Number(response[fields[target]]) || 0;
    result.warningCount += Number(response.warningCount) || 0;
    completed.push(labels[target]);
    await onComplete(target, response);
  }
  return result;
}
