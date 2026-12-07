import test from 'node:test';
import assert from 'node:assert/strict';

import { flashGet, getFlashConfigurationError } from './flash.js';

const FLASH_CORE_BASE_URL = 'https://api.flashapp.services/core/v1/';
const ENV_NAMES = ['FLASH_GATEWAY_URL', 'FLASH_GATEWAY_TOKEN', 'FLASH_API_KEY'];

const snapshotEnv = () => Object.fromEntries(ENV_NAMES.map((name) => [name, process.env[name]]));

const restoreEnv = (snapshot) => {
  ENV_NAMES.forEach((name) => {
    if (snapshot[name] === undefined) delete process.env[name];
    else process.env[name] = snapshot[name];
  });
};

test('flashGet usa o gateway n8n sem expor a chave Flash', async () => {
  const env = snapshotEnv();
  const originalFetch = global.fetch;

  process.env.FLASH_GATEWAY_URL = 'https://n8n.example.com/webhook/flash-api-gateway';
  process.env.FLASH_GATEWAY_TOKEN = 'gateway-secret';
  process.env.FLASH_API_KEY = 'legacy-key-must-not-leak';

  let calls = 0;
  global.fetch = async (input, init = {}) => {
    calls += 1;
    assert.equal(String(input), process.env.FLASH_GATEWAY_URL);
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.Authorization, 'Bearer gateway-secret');
    assert.equal(init.headers['x-flash-auth'], undefined);

    const body = JSON.parse(init.body);
    assert.deepEqual(body, {
      target: 'core',
      path: 'employees',
      query: {
        page: '2',
        limit: '100',
        companyId: 'company-123',
      },
    });
    assert.equal(JSON.stringify(init).includes('legacy-key-must-not-leak'), false);

    return new Response(JSON.stringify({ records: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const payload = await flashGet(FLASH_CORE_BASE_URL, '/employees', {
      page: 2,
      limit: 100,
      companyId: 'company-123',
      ignored: null,
    });

    assert.deepEqual(payload, { records: [] });
    assert.equal(calls, 1);
    assert.equal(getFlashConfigurationError(), null);
  } finally {
    global.fetch = originalFetch;
    restoreEnv(env);
  }
});

test('configuração parcial do gateway é recusada mesmo com chave legada', () => {
  const env = snapshotEnv();

  process.env.FLASH_GATEWAY_URL = 'https://n8n.example.com/webhook/flash-api-gateway';
  delete process.env.FLASH_GATEWAY_TOKEN;
  process.env.FLASH_API_KEY = 'legacy-key';

  try {
    assert.equal(
      getFlashConfigurationError(),
      'FLASH_GATEWAY_URL e FLASH_GATEWAY_TOKEN devem ser configuradas juntas.',
    );
  } finally {
    restoreEnv(env);
  }
});
