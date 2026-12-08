import test from 'node:test';
import assert from 'node:assert/strict';
import { flashGet, getFlashConfigurationError } from './flash.js';
import { deriveGatewayCredentials, sealGatewayMessage, openGatewayMessage, createGatewayRequest, createGatewayEnvelope, openGatewayEnvelope, validateGatewayRequest, validateGatewayResponse } from './flashGatewayCrypto.js';

const BASE = 'https://api.flashapp.services/core/v1/';
const KEY = 'ab'.repeat(32);
const names = ['FLASH_GATEWAY_URL', 'FLASH_GATEWAY_KEY', 'FLASH_GATEWAY_TOKEN', 'FLASH_API_KEY'];

test('native n8n format: independent keys, authenticated encryption, MAC and expiration', async () => {
  assert.equal(new Set(Object.values(deriveGatewayCredentials(KEY))).size, 3);
  const request = createGatewayRequest('core', 'employees', {page:'1',companyId:'empresa-teste'});
  const envelope = await createGatewayEnvelope(KEY,request);
  assert.equal(Buffer.from(envelope.ciphertext,'base64')[0],1);
  assert.deepEqual(await openGatewayEnvelope(KEY,envelope),request);
  assert.notEqual(await sealGatewayMessage(KEY,'request',request),envelope.ciphertext);
  await assert.rejects(openGatewayMessage(KEY,'response',envelope.ciphertext));
  await assert.rejects(openGatewayMessage('cd'.repeat(32),'request',envelope.ciphertext));
  const tampered = Buffer.from(envelope.ciphertext,'base64');
  tampered[45] ^= 1;
  await assert.rejects(openGatewayMessage(KEY,'request',tampered.toString('base64')));
  await assert.rejects(openGatewayEnvelope(KEY,{...envelope,ciphertext:tampered.toString('base64')}));
  await assert.rejects(openGatewayEnvelope(KEY,envelope,request.expiresAt+1));
  validateGatewayRequest(request,request.issuedAt);
  assert.throws(()=>validateGatewayRequest(request,request.expiresAt+1));
  assert.throws(()=>validateGatewayResponse({version:2,requestId:'outro',statusCode:200,payload:{}},request.requestId));
});

test('flashGet sends authenticated ciphertext only and rejects plaintext responses', async () => {
  const previous = Object.fromEntries(names.map(name=>[name,process.env[name]]));
  const originalFetch = global.fetch;
  process.env.FLASH_GATEWAY_URL = 'http://gateway.example.com:8080/webhook/flash-api-gateway-secure';
  process.env.FLASH_GATEWAY_KEY = KEY;
  process.env.FLASH_GATEWAY_TOKEN = 'old-bearer';
  process.env.FLASH_API_KEY = 'legacy-key';
  let calls=0;
  global.fetch=async(input,init={})=>{
    calls++;
    assert.equal(input,process.env.FLASH_GATEWAY_URL);
    assert.equal(init.method,'POST');
    assert.equal(init.redirect,'error');
    assert.equal(init.headers.Authorization,undefined);
    assert.equal(init.headers['x-flash-auth'],undefined);
    assert.deepEqual(Object.keys(JSON.parse(init.body)),['version','issuedAt','ciphertext','mac']);
    for(const value of ['empresa-teste',KEY,'legacy-key','old-bearer']) assert.ok(!JSON.stringify(init).includes(value));
    const request=await openGatewayEnvelope(KEY,JSON.parse(init.body));
    assert.equal(request.target,'core');
    assert.equal(request.path,'employees');
    assert.deepEqual(request.query,{page:'2',limit:'100',companyId:'empresa-teste'});
    return new Response(JSON.stringify({version:2,ciphertext:await sealGatewayMessage(KEY,'response',{
      version:2,requestId:request.requestId,statusCode:200,payload:{records:[]},
    })}),{status:200});
  };
  try {
    assert.equal(getFlashConfigurationError(),null);
    assert.deepEqual(await flashGet(BASE,'employees',{page:2,limit:100,companyId:'empresa-teste',ignored:null}),{records:[]});
    assert.equal(calls,1);
    global.fetch=async()=>new Response(JSON.stringify({records:[]}),{status:200});
    await assert.rejects(flashGet(BASE,'employees'),{code:'FLASH_GATEWAY_RESPONSE_INVALID'});
    delete process.env.FLASH_GATEWAY_KEY;
    assert.ok(getFlashConfigurationError());
    await assert.rejects(flashGet(BASE,'employees'),{code:'FLASH_CONFIGURATION_ERROR'});
  } finally {
    global.fetch=originalFetch;
    for(const name of names){
      if(previous[name]===undefined)delete process.env[name];
      else process.env[name]=previous[name];
    }
  }
});
