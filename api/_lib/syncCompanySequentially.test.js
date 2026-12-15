import test from 'node:test';
import assert from 'node:assert/strict';
import { syncCompanySequentially } from '../../src/lib/syncCompanySequentially.js';
test('executa três requisições independentes em ordem e agrega contagens sem duplicar funcionários', async () => {
  const calls = [];
  const result = await syncCompanySequentially('empresa', async (key, target) => {
    assert.equal(key, 'empresa');
    calls.push('request:' + target);
    return { success: true, employeesProcessed: 58, departmentsProcessed: 7, allocationsProcessed: 100, warningCount: 1 };
  }, async target => { calls.push('start:' + target); }, async target => { calls.push('done:' + target); });
  assert.deepEqual(calls, ['start:departments','request:departments','done:departments','start:employees','request:employees','done:employees','start:schedules','request:schedules','done:schedules']);
  assert.deepEqual(result, { employeesProcessed: 58, departmentsProcessed: 7, allocationsProcessed: 100, warningCount: 3 });
});
test('falha impede etapas seguintes', async () => {
  const calls = [];
  await assert.rejects(syncCompanySequentially('empresa', async (_, target) => {
    calls.push(target);
    if (target === 'employees') throw Error('timeout');
    return { success: true };
  }), /Funcionários: timeout.*Departamentos/);
  assert.deepEqual(calls, ['departments','employees']);
});
