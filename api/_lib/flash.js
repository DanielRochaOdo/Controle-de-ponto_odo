import { TimeNormalizationError, normalizeFlashTemporal } from './timezone.js';
import { attendanceIdentity, createEmployeeDirectory, EmployeeIdentityError, identifier } from './employeeDirectory.js';

const FLASH_CORE_BASE_URL = 'https://api.flashapp.services/core/v1/';
const FLASH_ATTENDANCE_BASE_URL = 'https://api.flashapp.services/time-and-attendance/v1/';

const FLASH_GATEWAY_TARGETS = new Map([
  [FLASH_CORE_BASE_URL, 'core'],
  [FLASH_ATTENDANCE_BASE_URL, 'attendance'],
]);

const envValue = (name) => String(process.env[name] || '').trim();

export function getFlashConfigurationError() {
  const gatewayUrl = envValue('FLASH_GATEWAY_URL');
  const gatewayToken = envValue('FLASH_GATEWAY_TOKEN');

  if (gatewayUrl || gatewayToken) {
    if (!gatewayUrl || !gatewayToken) {
      return 'FLASH_GATEWAY_URL e FLASH_GATEWAY_TOKEN devem ser configuradas juntas.';
    }

    try {
      const parsed = new URL(gatewayUrl);
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        return 'FLASH_GATEWAY_URL deve usar HTTP ou HTTPS.';
      }
    } catch {
      return 'FLASH_GATEWAY_URL inválida.';
    }

    return null;
  }

  // Compatibilidade temporária para desenvolvimento/rollback.
  // Produção deve usar o gateway n8n para que o egress ocorra pelo IP homologado.
  if (envValue('FLASH_API_KEY')) return null;

  return 'Integração Flash não configurada. Configure FLASH_GATEWAY_URL e FLASH_GATEWAY_TOKEN.';
}

export function isFlashConfigured() {
  return getFlashConfigurationError() === null;
}

function getFlashTransport(baseUrl) {
  const configurationError = getFlashConfigurationError();
  if (configurationError) {
    const error = new Error(configurationError);
    error.code = 'FLASH_CONFIGURATION_ERROR';
    throw error;
  }

  const gatewayUrl = envValue('FLASH_GATEWAY_URL');
  const gatewayToken = envValue('FLASH_GATEWAY_TOKEN');
  if (gatewayUrl && gatewayToken) {
    const target = FLASH_GATEWAY_TARGETS.get(baseUrl);
    if (!target) {
      const error = new Error(`Base URL da Flash não suportada pelo gateway: ${baseUrl}`);
      error.code = 'FLASH_GATEWAY_TARGET_UNSUPPORTED';
      throw error;
    }
    return { type: 'gateway', gatewayUrl, gatewayToken, target };
  }

  return { type: 'direct', apiKey: envValue('FLASH_API_KEY') };
}

const pick = (object, paths) => {
  for (const path of paths) {
    const value = path.split('.').reduce((current, key) => current?.[key], object);
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return null;
};
const asArray = (value) => Array.isArray(value) ? value : [];

async function parseFlashJson(response, url) {
  const body = await response.text();
  if (!body) return {};
  try {
    return JSON.parse(body);
  } catch (cause) {
    const error = new Error(`Flash API retornou JSON inválido em ${url.pathname}.`, { cause });
    error.code = 'FLASH_INVALID_JSON';
    error.status = response.status;
    error.endpoint = `${url.origin}${url.pathname}`;
    throw error;
  }
}

export async function flashGet(baseUrl, path, query = {}) {
  const transport = getFlashTransport(baseUrl);
  const normalizedPath = String(path).replace(/^\/+/, '');
  const url = new URL(normalizedPath, baseUrl);
  const normalizedQuery = {};

  Object.entries(query).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    const normalizedValue = String(value);
    url.searchParams.set(key, normalizedValue);
    normalizedQuery[key] = normalizedValue;
  });

  const retryableStatuses = new Set([405, 408, 425, 429, 500, 502, 503, 504]);
  let response;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      if (transport.type === 'gateway') {
        response = await fetch(transport.gatewayUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${transport.gatewayToken}`,
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            target: transport.target,
            path: normalizedPath,
            query: normalizedQuery,
          }),
        });
      } else {
        response = await fetch(url, {
          headers: {
            'x-flash-auth': transport.apiKey,
            Accept: 'application/json',
          },
        });
      }
    } catch (error) {
      if (attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * (2 ** attempt)));
      continue;
    }

    if (!retryableStatuses.has(response.status) || attempt === 2) break;

    const retryAfter = Number(response.headers.get('retry-after'));
    const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.min(retryAfter * 1000, 10000)
      : 1000 * (2 ** attempt);
    await response.body?.cancel();
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }

  const payload = await parseFlashJson(response, url);

  if (!response.ok) {
    const source = transport.type === 'gateway' ? 'Gateway n8n da Flash' : 'Flash API';
    const error = new Error(payload?.message || payload?.error || `${source} respondeu ${response.status}`);
    error.code = transport.type === 'gateway' ? 'FLASH_GATEWAY_HTTP_ERROR' : 'FLASH_HTTP_ERROR';
    error.status = response.status;
    error.endpoint = `${url.origin}${url.pathname}`;
    error.requestId = payload?.request_id || payload?.requestId || null;
    throw error;
  }

  return payload;
}

function validateCoreEmployee(employee, companyId) {
  if (!employee || typeof employee !== 'object' || Array.isArray(employee) ||
      typeof employee.id !== 'string' || !employee.id.trim() ||
      typeof employee.name !== 'string' || !employee.name.trim()) {
    const error = new Error(`Flash Core retornou colaborador sem id ou name válido (empresa=${companyId}).`);
    error.code = 'FLASH_CORE_EMPLOYEE_INVALID';
    throw error;
  }
  return employee;
}

function assertCoreEmployeeCompany(employee, companyId) {
  const employments = Array.isArray(employee.employments) ? employee.employments : [];
  // Vínculos inativos também são legítimos para marcações históricas.
  const associated = employments.some((employment) =>
    String(employment.companyId || '') === String(companyId));
  if (employee.companyId && String(employee.companyId) !== String(companyId) && !associated) {
    const error = new Error(`Flash Core não confirmou vínculo do colaborador ${employee.id} com empresa ${companyId}.`);
    error.code = 'FLASH_CORE_EMPLOYEE_COMPANY_MISMATCH';
    throw error;
  }
}

export async function getEmployeeById(companyId, employeeId) {
  if (!employeeId || typeof employeeId !== 'string') throw new Error('employeeId obrigatório para consulta individual no Flash Core.');
  // Endpoint oficial de detalhe: acionado apenas para IDs ausentes da listagem já sincronizada.
  const employee = await flashGet(FLASH_CORE_BASE_URL, `employees/${encodeURIComponent(employeeId)}`);
  const validated = validateCoreEmployee(employee, companyId);
  assertCoreEmployeeCompany(validated, companyId);
  if (validated.id !== employeeId) {
    const error = new Error(`Flash Core retornou ID divergente para colaborador ${employeeId} (empresa=${companyId}).`);
    error.code = 'FLASH_CORE_EMPLOYEE_ID_MISMATCH';
    throw error;
  }
  return validated;
}

export async function listEmployees(companyId, { externalIds = null } = {}) {
  const records = [];
  const seen = new Set();
  const limit = 100;
  for (let page = 1; page <= 100; page += 1) {
    const payload = await flashGet(FLASH_CORE_BASE_URL, 'employees', { page, limit, companyId, externalIds });
    if (!Array.isArray(payload?.records)) {
      const error = new Error(`Flash Core retornou lista de funcionários sem records[] (empresa=${companyId}, página=${page}).`);
      error.code = 'FLASH_CORE_EMPLOYEE_RESPONSE_INVALID';
      throw error;
    }
    const current = payload.records;
    for (const value of current) {
      const employee = validateCoreEmployee(value, companyId);
      if (seen.has(employee.id)) {
        const error = new Error(`Flash Core repetiu employeeId ${employee.id} na paginação (empresa=${companyId}, página=${page}).`);
        error.code = 'FLASH_CORE_EMPLOYEE_DUPLICATE';
        throw error;
      }
      seen.add(employee.id);
      records.push(employee);
    }
    const rawTotalPages = pick(payload, ['metadata.totalPages', 'metadata.pages']);
    const totalPages = rawTotalPages === null ? null : Number(rawTotalPages);
    if (totalPages === 0 && page === 1 && current.length === 0) return records;
    if (totalPages !== null && (!Number.isInteger(totalPages) || totalPages < page)) {
      const error = new Error(`Paginação inconsistente no Flash Core (empresa=${companyId}, página=${page}, totalPages=${rawTotalPages}).`);
      error.code = 'FLASH_CORE_PAGINATION_INVALID';
      throw error;
    }
    if (totalPages !== null ? page >= totalPages : current.length < limit) return records;
    if (current.length === 0) {
      const error = new Error(`Flash Core retornou página vazia antes do fim (empresa=${companyId}, página=${page}, totalPages=${totalPages}).`);
      error.code = 'FLASH_CORE_PAGINATION_INVALID';
      throw error;
    }
  }
  const error = new Error(`Flash Core excedeu 100 páginas de funcionários na empresa ${companyId}; sincronização interrompida para não gravar cadastro incompleto.`);
  error.code = 'FLASH_CORE_PAGINATION_LIMIT';
  throw error;
}

export async function listDepartments(companyId) {
  const payload = await flashGet(FLASH_CORE_BASE_URL, 'departments', { companyId });
  if (Array.isArray(payload)) return payload;
  return asArray(payload?.records || payload?.data);
}

export async function listTimetableAllocations(companyId, startDate, endDate, employeeId = null) {
  const payload = await flashGet(FLASH_ATTENDANCE_BASE_URL, 'timetables/allocations', {
    companyId,
    startDate: `${startDate}T00:00:00.000Z`,
    endDate: `${endDate}T23:59:59.999Z`,
    employeeId,
  });
  return asArray(payload?.data);
}

export async function listAttendanceDay(companyId, date) {
  const payload = await flashGet(FLASH_ATTENDANCE_BASE_URL, 'attendance/day', { companyId, date });
  if (!Array.isArray(payload?.data)) {
    const error = new Error(`Flash retornou resposta de marcações sem data[] (empresa=${companyId}, data=${date}).`);
    error.code = 'FLASH_ATTENDANCE_RESPONSE_INVALID';
    throw error;
  }
  return payload.data;
}

export function dateRange(startDate, endDate) {
  const result = [];
  const cursor = new Date(`${startDate}T12:00:00Z`);
  const end = new Date(`${endDate}T12:00:00Z`);
  while (cursor <= end) {
    result.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return result;
}

export function parseTimetableName(value) {
  const raw = String(value || '');
  const times = (raw.match(/(?:[01]?\d|2[0-3]):[0-5]\d/g) || []).map((time) => {
    const [hour, minute] = time.split(':');
    return `${hour.padStart(2, '0')}:${minute}`;
  });

  return {
    times,
    entry: times[0] || null,
    breakStart: times.length >= 4 ? times[1] : null,
    breakEnd: times.length >= 4 ? times[times.length - 2] : null,
    exit: times.length >= 2 ? times[times.length - 1] : null,
  };
}

const normalizeClock = (value, field = null) => {
  if (value === null || value === undefined || value === '') return null;
  return normalizeFlashTemporal(value, { field }).time;
};

const MARK_TIME_FIELDS = [
  'occurredAt',
  'clockedAt',
  'dateTime',
  'datetime',
  'timestamp',
  'markedAt',
  'attendanceAt',
  'punchAt',
  'time',
  'hour',
  'value',
];

function extractMarkTime(mark) {
  if (typeof mark === 'string' || typeof mark === 'number' || mark instanceof Date) {
    return normalizeFlashTemporal(mark, { field: 'mark' });
  }
  if (!mark || typeof mark !== 'object') return null;

  for (const field of MARK_TIME_FIELDS) {
    const value = mark[field];
    if (value === undefined || value === null || value === '') continue;
    return { ...normalizeFlashTemporal(value, { field }), field };
  }

  return null;
}

function findMarkArrays(value, depth = 0, result = [], seen = new Set()) {
  if (!value || depth > 5) return result;
  if (Array.isArray(value)) {
    value.forEach((item) => findMarkArrays(item, depth + 1, result, seen));
    return result;
  }
  if (typeof value === 'object') {
    Object.entries(value).forEach(([key, child]) => {
      const normalizedKey = key.toLowerCase();
      if (/(schedule|timetable|contract|shift|scale|escala)/.test(normalizedKey)) return;
      if (
        Array.isArray(child)
        && /(punch|mark|attendance|clock|entr|batida|record|time)/.test(normalizedKey)
        && !seen.has(child)
      ) {
        seen.add(child);
        result.push(child);
      }
      findMarkArrays(child, depth + 1, result, seen);
    });
  }
  return result;
}

function isAdjusted(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 3) return false;
  for (const [key, child] of Object.entries(value)) {
    const normalized = key.toLowerCase();
    if (/(adjust|edit|manual|changed|alterad)/.test(normalized) && child === true) return true;
    if (typeof child === 'string' && /(adjust|manual|editad)/i.test(child) && /(type|status|source|origin)/.test(normalized)) return true;
    if (child && typeof child === 'object' && isAdjusted(child, depth + 1)) return true;
  }
  return false;
}

function collectPunches(items, day) {
  const values = [];
  const addPunch = (temporal, adjusted) => {
    if (!temporal) return;
    values.push({
      time: temporal.time,
      localDate: temporal.localDate || day,
      adjusted,
      sourceKind: temporal.kind,
      sourceField: temporal.field || null,
    });
  };

  items.forEach((item) => {
    addPunch(extractMarkTime(item), isAdjusted(item));
    findMarkArrays(item).forEach((array) => array.forEach((mark) => {
      addPunch(extractMarkTime(mark), isAdjusted(mark) || isAdjusted(item));
    }));
  });

  const unique = new Map();
  values.forEach((value) => {
    const key = `${value.localDate}T${value.time}`;
    const previous = unique.get(key);
    unique.set(key, {
      ...previous,
      ...value,
      adjusted: value.adjusted || previous?.adjusted || false,
    });
  });

  return [...unique.values()].sort((a, b) => (
    `${a.localDate}T${a.time}`.localeCompare(`${b.localDate}T${b.time}`)
  ));
}

const timeToSeconds = (time) => {
  if (!time) return null;
  const [hour, minute, second = '0'] = String(time).split(':');
  const h = Number(hour);
  const m = Number(minute);
  const s = Number(second);
  if (![h, m, s].every(Number.isFinite)) return null;
  return h * 3600 + m * 60 + s;
};

function collectScheduleTimes(value, depth = 0, result = []) {
  if (value === null || value === undefined || depth > 6) return result;
  if (typeof value === 'string') {
    if (!/^\d{4}-\d{2}-\d{2}[T ]/.test(value)) {
      (value.match(/(?:[01]?\d|2[0-3]):[0-5]\d/g) || []).forEach((match) => result.push(match.padStart(5, '0')));
    }
    return result;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectScheduleTimes(item, depth + 1, result));
    return result;
  }
  if (typeof value === 'object') {
    Object.entries(value).forEach(([key, child]) => {
      if (/^(startDate|endDate|createdAt|updatedAt|allocationStartDate|allocation_start_date)$/i.test(key)) return;
      collectScheduleTimes(child, depth + 1, result);
    });
  }
  return result;
}

function expectedTimesFromValue(value, allowRecursive = true) {
  const explicitEntry = normalizeClock(
    pick(value, ['scheduledEntry', 'scheduled_entry', 'expectedEntry', 'entryTime', 'startTime', 'workStart']),
    'scheduledEntry',
  );
  const explicitExit = normalizeClock(
    pick(value, ['scheduledExit', 'scheduled_exit', 'expectedExit', 'exitTime', 'endTime', 'workEnd']),
    'scheduledExit',
  );
  if (explicitEntry || explicitExit || !allowRecursive) return { entry: explicitEntry, exit: explicitExit };
  const times = [...new Set(collectScheduleTimes(value))].filter(Boolean).sort((a, b) => timeToSeconds(a) - timeToSeconds(b));
  return { entry: times[0] || null, exit: times[times.length - 1] || null };
}

const SPECIAL_WEEKDAY_TAGS = {
  SEGS: { weekday: 1, field: 'exit', offsetSeconds: -3600 },
  TERS: { weekday: 2, field: 'exit', offsetSeconds: -3600 },
  QUAS: { weekday: 3, field: 'exit', offsetSeconds: -3600 },
  QUIS: { weekday: 4, field: 'exit', offsetSeconds: -3600 },
  SEXS: { weekday: 5, field: 'exit', offsetSeconds: -3600 },
  SEGE: { weekday: 1, field: 'entry', offsetSeconds: 3600 },
  TERE: { weekday: 2, field: 'entry', offsetSeconds: 3600 },
  QUAE: { weekday: 3, field: 'entry', offsetSeconds: 3600 },
  QUIE: { weekday: 4, field: 'entry', offsetSeconds: 3600 },
  SEXE: { weekday: 5, field: 'entry', offsetSeconds: 3600 },
  SABE: { weekday: 6, field: 'entry', offsetSeconds: 3600 },
};
function applySpecialWeekdayAdjustment(scheduleTime, allocation, day, field) {
  if (!scheduleTime) return scheduleTime;

  const timetableName = String(pick(allocation, [
    'timetable_name',
    'timetableName',
    'raw_payload.timetableName',
  ]) || '');
  const rawTag = timetableName.match(/\((SEGS|TERS|QUAS|QUIS|SEXS|SEGE|TERE|QUAE|QUIE|SEXE|S[ÁA]BE)\)\s*$/i)?.[1];
  const tag = rawTag?.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
  const rule = SPECIAL_WEEKDAY_TAGS[tag];
  if (!rule || rule.field !== field || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return scheduleTime;

  const weekday = new Date(`${day}T00:00:00.000Z`).getUTCDay();
  if (weekday !== rule.weekday) return scheduleTime;

  const [hour, minute, second = '00'] = scheduleTime.split(':').map(Number);
  const secondsInDay = 24 * 60 * 60;
  const adjustedSeconds = (hour * 3600 + minute * 60 + second + rule.offsetSeconds + secondsInDay) % secondsInDay;
  const adjustedHour = String(Math.floor(adjustedSeconds / 3600)).padStart(2, '0');
  const adjustedMinute = String(Math.floor((adjustedSeconds % 3600) / 60)).padStart(2, '0');
  const adjustedSecond = String(adjustedSeconds % 60).padStart(2, '0');
  return `${adjustedHour}:${adjustedMinute}:${adjustedSecond}`;
}

function employeeIdentity(value) {
  return {
    id: String(pick(value, ['employeeId', 'flash_employee_id', 'employee.id', 'employee.employeeId', 'collaboratorId', 'personId']) || ''),
    externalId: String(pick(value, ['externalId', 'external_id', 'employee.externalId']) || ''),
  };
}

function allocationStart(allocation) {
  return String(pick(allocation, ['allocationStartDate', 'allocation_start_date', 'startDate', 'validFrom', 'allocationStart']) || '').slice(0, 10);
}

function allocationMatches(allocation, employee, day) {
  const identity = employeeIdentity(allocation);
  if (identity.id && identity.id !== employee.id) return false;
  if (!identity.id && identity.externalId && identity.externalId !== employee.externalId) return false;
  const start = allocationStart(allocation);
  const end = String(pick(allocation, ['endDate', 'validTo', 'allocationEnd', 'allocation_end_date']) || '').slice(0, 10);
  if (start && day < start) return false;
  if (end && day > end) return false;
  return Boolean(identity.id || identity.externalId);
}

function findAllocation(allocations, employee, day) {
  return allocations
    .filter((candidate) => allocationMatches(candidate, employee, day))
    .sort((a, b) => allocationStart(b).localeCompare(allocationStart(a)))[0] || null;
}

function sanitizeAttendance(items) {
  return items.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const { documentNumber, pis, ...safe } = item;
    return safe;
  });
}

function withTimeNormalizationContext(error, { companyId, employeeId, externalId, day }) {
  if (!(error instanceof TimeNormalizationError)) return error;
  const employeeRef = employeeId || externalId || 'sem-identificador';
  const wrapped = new Error(
    `Falha ao normalizar horário da Flash para America/Fortaleza (empresa=${companyId}, colaborador=${employeeRef}, data=${day}, campo=${error.field || 'desconhecido'}, valor=${error.inputPreview || 'nulo'}). ${error.message}`,
    { cause: error },
  );
  wrapped.code = error.code;
  wrapped.field = error.field;
  wrapped.inputType = error.inputType;
  return wrapped;
}

export function normalizeAttendanceDay({ day, attendance, employees, allocations, companyId, userId, importRunId, directory }) {
  const employeeDirectory = directory || createEmployeeDirectory(employees, companyId);
  const grouped = new Map();
  attendance.forEach((item) => {
    const identity = attendanceIdentity(item);
    const employee = employeeDirectory.resolve(identity);
    if (!employee) {
      throw new EmployeeIdentityError(
        'FLASH_ATTENDANCE_EMPLOYEE_NOT_FOUND',
        `Marcação sem cadastro Core correspondente (empresa=${companyId}, data=${day}, employeeId=${identity.id || 'ausente'}, externalId=${identity.externalId || 'ausente'}).`,
        { companyId, day, employeeId: identity.id, externalId: identity.externalId },
      );
    }
    const employeeId = identifier(employee.flash_employee_id);
    if (!grouped.has(employeeId)) grouped.set(employeeId, {
      employeeId,
      externalId: identifier(employee.external_id),
      employee,
      items: [],
    });
    grouped.get(employeeId).items.push(item);
  });

  return [...grouped.values()].map((group) => {
    const employee = group.employee;
    let punches;
    let attendanceExpected;
    try {
      punches = collectPunches(group.items, day);
      attendanceExpected = expectedTimesFromValue(group.items[0], false);
    } catch (error) {
      throw withTimeNormalizationContext(error, {
        companyId,
        employeeId: group.employeeId,
        externalId: group.externalId,
        day,
      });
    }

    const first = punches[0] || null;
    const last = punches.length >= 2 && punches.length % 2 === 0 ? punches[punches.length - 1] : null;
    const allocation = findAllocation(allocations, {
      id: group.employeeId || String(employee.id || employee.flash_employee_id || ''),
      externalId: group.externalId || String(employee.externalId || employee.external_id || ''),
    }, day);

    let allocationExpected;
    try {
      allocationExpected = expectedTimesFromValue(allocation || {}, true);
    } catch (error) {
      throw withTimeNormalizationContext(error, {
        companyId,
        employeeId: group.employeeId,
        externalId: group.externalId,
        day,
      });
    }

    const scheduledEntry = applySpecialWeekdayAdjustment(
      attendanceExpected.entry || allocationExpected.entry,
      allocation,
      day,
      'entry',
    );
    const scheduledExit = applySpecialWeekdayAdjustment(
      attendanceExpected.exit || allocationExpected.exit,
      allocation,
      day,
      'exit',
    );
    const actualEntry = first?.time || null;
    const actualExit = last?.time || null;
    const employeeName = employee.employee_name;
    const department = pick(employee, ['departments.0.name', 'department.name', 'department', 'department_name']) || pick(group.items[0], ['departmentName', 'department.name', 'department']) || null;
    const stableEmployeeId = group.employeeId;

    return {
      user_id: userId,
      import_run_id: importRunId,
      source_key: `${companyId}:${stableEmployeeId}:${day}`,
      flash_employee_id: group.employeeId || null,
      employee_name: employeeName,
      department,
      work_date: day,
      scheduled_entry: scheduledEntry,
      scheduled_exit: scheduledExit,
      actual_entry: actualEntry,
      actual_exit: actualExit,
      // A Flash fornece apenas a informação de ajuste. A função/trigger do banco
      // é a única responsável pelos limiares de classificação e pela recomputação.
      entry_status: first?.adjusted ? 'adjusted' : null,
      exit_status: last?.adjusted ? 'adjusted' : null,
      raw_payload: { attendance: sanitizeAttendance(group.items), allocation: allocation || null },
      imported_at: new Date().toISOString(),
    };
  });
}
