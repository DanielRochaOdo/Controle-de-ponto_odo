// Read-only handshake; no call to the Flash API.
import { validGatewayKey, createGatewayRequest, createGatewayEnvelope, openGatewayMessage, validateGatewayResponse } from '../api/_lib/flashGatewayCrypto.js';
const key = process.env.FLASH_GATEWAY_KEY;
const url = process.env.FLASH_GATEWAY_URL;
if (!validGatewayKey(key) || !url) throw new Error('Configure FLASH_GATEWAY_KEY e FLASH_GATEWAY_URL no ambiente.');
const endpoint = new URL(url);
if (!['http:','https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !endpoint.pathname.endsWith('/flash-api-gateway-secure')) {
  throw new Error('URL do gateway cifrado inválida.');
}
async function post(body) {
  return fetch(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
    headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(body)});
}
const request = createGatewayRequest('core','__probe__',{});
const envelope = await createGatewayEnvelope(key,request);
const denied = await post({...envelope,mac:(envelope.mac[0]==='0'?'1':'0')+envelope.mac.slice(1)});
if (denied.status !== 403) throw new Error('Gateway não bloqueou MAC inválido: HTTP '+denied.status);
await denied.body?.cancel();
const result = await post(envelope);
if(result.status !== 200) throw new Error('Gateway retornou HTTP '+result.status);
const body = await result.json();
if(body?.version !== 2) throw new Error('Envelope de resposta inválido.');
const data = validateGatewayResponse(await openGatewayMessage(key,'response',body.ciphertext),request.requestId);
if(data.statusCode !== 400 || data.payload?.error !== 'FLASH_GATEWAY_REQUEST_REJECTED') throw new Error('Resposta autenticada inesperada.');
console.log('OK: HMAC inválido rejeitado; comunicação AES-GCM bidirecional autenticada; nenhuma chamada à API Flash.');
