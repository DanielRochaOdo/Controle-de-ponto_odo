// Diagnóstico somente leitura, sem imprimir IDs, nomes ou dados pessoais.
import { flashGet, listEmployees } from '../api/_lib/flash.js';
const [companyId, month] = process.argv.slice(2);
if (!companyId || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month || '')) {
  console.error('Uso: node scripts/probe-flash-schedule-bulk.mjs COMPANY_ID AAAA-MM');
  process.exit(1);
}
const base = 'https://api.flashapp.services/time-and-attendance/v1/';
const startDate = month + '-01T00:00:00.000Z';
const [year, m] = month.split('-').map(Number);
const endDate = new Date(Date.UTC(year, m, 0, 23, 59, 59, 999)).toISOString();
const query = { companyId, startDate, endDate };
const noTimetable = (error) => /timetables?\s+(default|allocations?)\s+not\s+found/i.test(String(error?.message || ''));
const getRows = async (extra = {}) => {
  const result = await flashGet(base, 'timetables/allocations', { ...query, ...extra });
  if (!Array.isArray(result?.data)) throw new Error('Resposta sem data[].');
  if (result.metadata?.totalPages > 1 || result.metadata?.hasNextPage || result.pagination?.hasNextPage || result.nextPage) throw new Error('Resposta paginada; completude não verificada.');
  return result.data;
};
const key = (row, id) => JSON.stringify([String(id), row.allocationId ?? null, row.timetableId ?? null, row.allocationStartDate ?? null, row.timetableName ?? null]);
async function main() {
  let bulk;
  const t = Date.now();
  try { bulk = await getRows(); }
  catch (error) {
    console.log('CONSULTA COLETIVA NÃO VALIDADA. HTTP:', error.status || 'indisponível');
    process.exitCode = 2;
    return;
  }
  console.log('Consulta coletiva: HTTP 200, registros:', bulk.length, 'tempo (ms):', Date.now() - t);
  const employees = await listEmployees(companyId);
  const byId = new Map(employees.map(e => [String(e.id), e]));
  const byExternal = new Map();
  const ambiguous = new Set();
  for (const e of employees) {
    if (e.externalId == null || e.externalId === '') continue;
    const k = String(e.externalId);
    if (byExternal.has(k)) ambiguous.add(k);
    byExternal.set(k, String(e.id));
  }
  const bulkKeys = new Set();
  let unknown = 0, errors = 0;
  for (const row of bulk) {
    const id = row.employeeId ? String(row.employeeId) : (!ambiguous.has(String(row.externalId)) ? byExternal.get(String(row.externalId)) : null);
    if (!id || !byId.has(id)) { unknown++; continue; }
    bulkKeys.add(key(row, id));
  }
  const individualKeys = new Set();
  const startIndividual = Date.now();
  for (let i = 0; i < employees.length; i += 5) {
    await Promise.all(employees.slice(i, i + 5).map(async e => {
      let rows;
      try { rows = await getRows({ employeeId: e.id }); }
      catch (error) {
        if (noTimetable(error)) rows = [];
        else if (e.externalId) {
          try { rows = await getRows({ externalId: e.externalId }); }
          catch (fallback) { if (noTimetable(fallback)) rows = []; else { errors++; return; } }
        } else { errors++; return; }
      }
      for (const row of rows) individualKeys.add(key(row, e.id));
    }));
  }
  const missing = [...individualKeys].filter(k => !bulkKeys.has(k)).length;
  const extra = [...bulkKeys].filter(k => !individualKeys.has(k)).length;
  console.log('Funcionários comparados:', employees.length);
  console.log('Alocações individuais distintas:', individualKeys.size, 'tempo (ms):', Date.now() - startIndividual);
  console.log('Ausentes na consulta coletiva:', missing);
  console.log('Extras na consulta coletiva:', extra);
  console.log('Identidades não reconhecidas:', unknown);
  console.log('Falhas nas consultas individuais:', errors);
  const ok = individualKeys.size > 0 && missing === 0 && extra === 0 && unknown === 0 && errors === 0;
  console.log(ok ? 'COMPARAÇÃO APROVADA PARA ESTE MÊS' : 'COMPARAÇÃO INCONCLUSIVA OU DIVERGENTE');
  if (!ok) process.exitCode = 2;
}
main().catch(error => { console.error('Diagnóstico interrompido. HTTP:', error?.status || 'indisponível'); process.exitCode = 1; });
