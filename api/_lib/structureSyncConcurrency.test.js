import test from 'node:test';
import assert from 'node:assert/strict';
import { mapConcurrent } from './structureSyncConcurrency.js';
import { syncFlashStructureCompany } from '../sync-flash-structure.js';

test('fila mantém concorrência limitada e resultados na ordem original', async () => {
  let active = 0, peak = 0;
  const starts = [], completed = [];
  let releaseFirst;
  const first = new Promise((resolve) => { releaseFirst = resolve; });
  const result = await mapConcurrent([0, 1, 2, 3], 2, async (item) => {
    starts.push(item); active++; peak = Math.max(peak, active);
    if (item === 0) await first;
    if (item === 2) releaseFirst();
    active--;
    return item * 10;
  }, async (_item, count) => { completed.push(count); });
  assert.deepEqual(result, [0, 10, 20, 30]);
  assert.equal(peak, 2);
  assert.deepEqual(starts, [0, 1, 2, 3]);
  assert.deepEqual(completed, [1, 2, 3, 4]);
});

test('fila encerra novas tarefas após falha e aguarda as já iniciadas', async () => {
  let active = 0;
  const starts = [];
  await assert.rejects(mapConcurrent([0, 1, 2, 3], 2, async (item) => {
    starts.push(item); active++;
    try {
      if (item === 0) throw new Error('falhou');
      await new Promise((resolve) => setTimeout(resolve, 10));
      return item;
    } finally { active--; }
  }), /falhou/);
  assert.deepEqual(starts, [0, 1]);
  assert.equal(active, 0);
});

test('sincronização completa consulta cadastros uma vez e reaproveita os dados', async () => {
  const calls = [], events = [];
  const employees = [{ id: 'e1' }];
  const departments = [{ id: 'd1', name: 'Departamento' }];
  const departmentsById = new Map([['d1', 'Departamento']]);
  const scheduleEmployees = [{ flash_employee_id: 'e1', employee_name: 'Pessoa', external_id: null }];
  const base = { employeesProcessed: 0, departmentsProcessed: 0, allocationsProcessed: 0, warningCount: 0, warnings: [] };
  const result = await syncFlashStructureCompany({
    company: { id: 'company' },
    onTargetStart: async (target) => { events.push('start:' + target); return target; },
    onTargetComplete: async (target, _result, id) => { assert.equal(target, id); events.push('done:' + target); },
    operations: {
      listEmployees: async (id) => { assert.equal(id, 'company'); calls.push('employees'); return employees; },
      listDepartments: async (id) => { assert.equal(id, 'company'); calls.push('departments'); return departments; },
      syncDepartments: async (args) => {
        assert.equal(args.sourceDepartments, departments);
        assert.equal(args.skipEmployeeBackfill, true);
        return { ...base, departmentsProcessed: 1, departmentsById };
      },
      syncEmployees: async (args) => {
        assert.equal(args.sourceEmployees, employees);
        assert.equal(args.sourceDepartmentsById, departmentsById);
        assert.equal(args.skipEmployeeBackfill, true);
        return { ...base, employeesProcessed: 1, scheduleEmployees };
      },
      syncSchedules: async (args) => {
        assert.equal(args.sourceEmployees, scheduleEmployees);
        return { ...base, employeesProcessed: 1, allocationsProcessed: 2, warningCount: 1, warnings: [{ message: 'aviso' }] };
      },
    },
  });
  assert.deepEqual(calls, ['departments', 'employees']);
  assert.deepEqual(events, ['start:departments', 'done:departments', 'start:employees', 'done:employees', 'start:schedules', 'done:schedules']);
  assert.equal(result.employeesProcessed, 1);
  assert.equal(result.departmentsProcessed, 1);
  assert.equal(result.allocationsProcessed, 2);
  assert.equal(result.warningCount, 1);
  assert.equal('scheduleEmployees' in result, false);
});

test('falha em funcionários não inicia horários nem informa sucesso geral', async () => {
  const events = [];
  await assert.rejects(syncFlashStructureCompany({
    company: { id: 'company' },
    onTargetStart: async (target) => { events.push(target); },
    operations: {
      listEmployees: async () => [],
      listDepartments: async () => [],
      syncDepartments: async () => ({ departmentsById: new Map() }),
      syncEmployees: async () => { throw new Error('Falha em funcionários'); },
      syncSchedules: async () => { throw new Error('Não deveria executar'); },
    },
  }), /Falha em funcionários/);
  assert.deepEqual(events, ['departments', 'employees']);
});
