import test from 'node:test';
import assert from 'node:assert/strict';
import { syncFlashStructureTarget, syncFlashStructureCompany } from '../sync-flash-structure.js';
import { openGatewayEnvelope, sealGatewayMessage } from './flashGatewayCrypto.js';

const KEY = 'ab'.repeat(32);
const COMPANY = { id: 'empresa-teste', key: 'teste', name: 'Empresa teste' };
const employee = (id, externalId = null) => ({
  flash_employee_id: id, external_id: externalId, employee_name: `Pessoa ${id || externalId}`,
});
const allocation = (id = 'e1') => ({
  employeeId: id, allocationId: 100, timetableId: 10,
  allocationStartDate: '2024-02-01', timetableName: '08:00 12:00 13:00 17:00',
});

function setup(t, {
  employees = [employee('e1')], now = '2026-12-15T15:00:00Z',
  timeZone = 'America/Fortaleza', respond = async () => ({ data: [] }),
} = {}) {
  const env = {
    APP_TIMEZONE: timeZone,
    FLASH_GATEWAY_URL: 'https://gateway.example.com/webhook/flash-api-gateway-secure',
    FLASH_GATEWAY_KEY: KEY,
  };
  const previous = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  t.mock.timers.enable({ apis: ['Date'], now: new Date(now) });

  const calls = [], updates = [], writes = [], progress = [];
  const historical = { source_key: 'historico-existente', allocation_start_date: '2023-01-01' };
  const stored = new Map([[historical.source_key, historical]]);
  let active = 0, peak = 0;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.equal(input, env.FLASH_GATEWAY_URL);
    const request = await openGatewayEnvelope(KEY, JSON.parse(init.body));
    calls.push(request);
    active += 1;
    peak = Math.max(peak, active);
    try {
      const result = await respond(request);
      return new Response(JSON.stringify({
        version: 2,
        ciphertext: await sealGatewayMessage(KEY, 'response', {
          version: 2, requestId: request.requestId,
          statusCode: result.statusCode || 200, payload: result.payload ?? result,
        }),
      }), { status: 200 });
    } finally {
      active -= 1;
    }
  });

  const supabase = {
    from(table) {
      const filters = [];
      const query = {
        select() { return query; },
        eq(key, value) { filters.push([key, value]); return query; },
        neq() { return query; },
        order() {
          assert.equal(table, 'flash_employees');
          assert.deepEqual(filters, [['user_id', 'usuario-teste'], ['flash_company_id', COMPANY.id]]);
          return Promise.resolve({ data: employees, error: null });
        },
        update(values) { updates.push({ table, values }); return query; },
        delete() {
          assert.notEqual(table, 'employee_schedule_allocations', 'O histórico de horários não deve ser apagado.');
          return query;
        },
        async upsert(rows, options) {
          writes.push({ table, rows, options });
          if (table === 'employee_schedule_allocations') {
            assert.equal(options.onConflict, 'user_id,source_key');
            for (const row of rows) stored.set(row.source_key, row);
          }
          return { error: null };
        },
        then(resolve, reject) { return Promise.resolve({ error: null }).then(resolve, reject); },
      };
      return query;
    },
  };
  return {
    supabase, calls, updates, writes, progress, stored, historical,
    peak: () => peak,
    run: () => syncFlashStructureTarget({
      supabase, userId: 'usuario-teste', company: COMPANY, target: 'schedules', runId: 'run-teste',
      onProgress: async (value) => { progress.push(value); },
    }),
  };
}

function assertWindow(request, startDate, endDate) {
  assert.equal(request.target, 'attendance');
  assert.equal(request.path, 'timetables/allocations');
  assert.equal(request.query.companyId, COMPANY.id);
  assert.equal(request.query.startDate, `${startDate}T00:00:00.000Z`);
  assert.equal(request.query.endDate, `${endDate}T23:59:59.999Z`);
}

test('dezembro faz uma consulta por funcionário, não doze, com concorrência máxima de cinco', async (t) => {
  const employees = Array.from({ length: 12 }, (_, i) => employee(`e${i}`));
  const fixture = setup(t, { employees, respond: async () => {
    await new Promise((resolve) => setTimeout(resolve, 2));
    return { data: [] };
  } });
  const result = await fixture.run();
  assert.equal(result.warningCount, 0);
  assert.equal(fixture.calls.length, employees.length);
  assert.equal(new Set(fixture.calls.map((call) => call.query.employeeId)).size, employees.length);
  for (const call of fixture.calls) assertWindow(call, '2024-01-01', '2026-12-15');
  assert.ok(fixture.peak() > 1 && fixture.peak() <= 5);
  assert.deepEqual(result.scheduleWindow, { startDate: '2024-01-01', endDate: '2026-12-15' });
  assert.deepEqual(fixture.progress.map((item) => item.current), [0, 5, 10, 12]);
  assert.ok(fixture.updates.some(({ values }) => values.current_stage === 'Consultando horários dos funcionários'));
  assert.ok(fixture.updates.every(({ values }) => !/mês a mês|competências|jan\/2026/.test(values.current_stage || '')));
});

for (const [label, now, timeZone, start, end] of [
  ['antes da virada em Fortaleza', '2027-01-01T01:00:00Z', 'America/Fortaleza', '2024-01-01', '2026-12-31'],
  ['depois da virada em Fortaleza', '2027-01-01T03:00:00Z', 'America/Fortaleza', '2025-01-01', '2027-01-01'],
  ['ano bissexto', '2024-02-29T15:00:00Z', 'America/Fortaleza', '2022-01-01', '2024-02-29'],
  ['fuso configurado', '2027-01-01T01:00:00Z', 'UTC', '2025-01-01', '2027-01-01'],
]) {
  test(`janela original respeita ${label}`, async (t) => {
    const fixture = setup(t, { now, timeZone });
    const result = await fixture.run();
    assert.equal(fixture.calls.length, 1);
    assertWindow(fixture.calls[0], start, end);
    assert.deepEqual(result.scheduleWindow, { startDate: start, endDate: end });
  });
}

test('grava escalas sem duplicação e preserva o histórico existente', async (t) => {
  const row = allocation();
  const fixture = setup(t, { respond: async () => ({ data: [row, row] }) });
  const result = await fixture.run();
  assert.equal(result.allocationsProcessed, 1);
  assert.equal(fixture.stored.size, 2);
  assert.equal(fixture.stored.get('historico-existente'), fixture.historical);
  const written = fixture.writes[0].rows[0];
  assert.equal(written.flash_company_id, COMPANY.id);
  assert.equal(written.user_id, 'usuario-teste');
  assert.equal(written.allocation_start_date, '2024-02-01');
  assert.equal(written.scheduled_entry, '08:00');
  assert.equal(written.scheduled_exit, '17:00');
});

test('fallback por externalId usa a mesma janela única', async (t) => {
  const fixture = setup(t, { employees: [employee('e1', 'ext1')], respond: async ({ query }) => (
    query.employeeId
      ? { statusCode: 404, payload: { message: 'Employee not found' } }
      : { data: [{ ...allocation(), employeeId: null, externalId: 'ext1' }] }
  ) });
  const result = await fixture.run();
  assert.equal(fixture.calls.length, 2);
  fixture.calls.forEach((call) => assertWindow(call, '2024-01-01', '2026-12-15'));
  assert.equal(fixture.calls[0].query.employeeId, 'e1');
  assert.equal(fixture.calls[1].query.externalId, 'ext1');
  assert.equal(result.externalIdFallbacks, 1);
  assert.equal(result.warningCount, 0);
  assert.equal(fixture.writes[0].rows[0].flash_employee_id, 'e1');
});

test('funcionário somente com externalId faz uma consulta', async (t) => {
  const fixture = setup(t, { employees: [employee(null, 'ext1')] });
  const result = await fixture.run();
  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.calls[0].query.externalId, 'ext1');
  assertWindow(fixture.calls[0], '2024-01-01', '2026-12-15');
  assert.equal(result.warningCount, 0);
});

test('retorno vazio não inicia outras consultas nem apaga histórico', async (t) => {
  const fixture = setup(t);
  const result = await fixture.run();
  assert.equal(fixture.calls.length, 1);
  assert.equal(result.allocationsProcessed, 0);
  assert.equal(result.warningCount, 0);
  assert.equal(fixture.writes.length, 0);
  assert.equal(fixture.stored.get('historico-existente'), fixture.historical);
});

test('ausência de horário mantém o tratamento atual sem fallback desnecessário', async (t) => {
  const fixture = setup(t, { employees: [employee('e1', 'ext1')], respond: async () => ({
    statusCode: 404, payload: { message: 'Timetables allocations not found' },
  }) });
  const result = await fixture.run();
  assert.equal(fixture.calls.length, 1);
  assert.equal(result.warningCount, 0);
  assert.equal(result.externalIdFallbacks, 0);
});

test('falha das duas identidades gera um aviso por funcionário, não avisos mensais', async (t) => {
  const fixture = setup(t, { employees: [employee('e1', 'ext1')], respond: async () => ({
    statusCode: 400, payload: { message: 'Consulta inválida' },
  }) });
  const result = await fixture.run();
  assert.equal(fixture.calls.length, 2);
  assert.equal(result.warningCount, 1);
  assert.equal(result.warnings[0].employeeId, 'e1');
  assert.equal(result.warnings[0].flashStatus, 400);
  assert.equal('month' in result.warnings[0], false);
  assert.equal(fixture.stored.get('historico-existente'), fixture.historical);
});

test('sem identificadores não consulta a Flash e informa o problema', async (t) => {
  const fixture = setup(t, { employees: [employee(null)] });
  const result = await fixture.run();
  assert.equal(fixture.calls.length, 0);
  assert.equal(result.warningCount, 1);
  assert.match(result.warnings[0].message, /sem employeeId e externalId/);
});

test('sem funcionários sincronizados não inicia horários', async (t) => {
  const fixture = setup(t, { employees: [] });
  await assert.rejects(fixture.run(), { statusCode: 409 });
  assert.equal(fixture.calls.length, 0);
});

test('fluxo completo usado pela sincronização automática também usa a janela única', async (t) => {
  const fixture = setup(t, { respond: async ({ path }) => {
    if (path === 'departments') return { records: [] };
    if (path === 'employees') return { records: [{ id: 'e1', name: 'Pessoa teste' }] };
    assert.equal(path, 'timetables/allocations');
    return { data: [allocation()] };
  } });
  const stages = [];
  const result = await syncFlashStructureCompany({
    supabase: fixture.supabase, userId: 'usuario-teste', company: COMPANY,
    onTargetStart: async (target) => { stages.push(target); },
  });
  assert.deepEqual(stages, ['departments', 'employees', 'schedules']);
  const schedules = fixture.calls.filter((call) => call.path === 'timetables/allocations');
  assert.equal(schedules.length, 1);
  assertWindow(schedules[0], '2024-01-01', '2026-12-15');
  assert.equal(result.allocationsProcessed, 1);
  assert.deepEqual(result.scheduleWindow, { startDate: '2024-01-01', endDate: '2026-12-15' });
});
