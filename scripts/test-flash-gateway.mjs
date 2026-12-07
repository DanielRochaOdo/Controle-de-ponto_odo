// Prova autenticada sem consultar colaboradores ou a API Flash.
import { validGatewayKey, createGatewayRequest, sealGatewayMessage, openGatewayMessage, validateGatewayResponse } from '../api/_lib/flashGatewayCrypto.js';
const key = process.env.FLASH_GATEWAY_KEY;
const url = process.env.FLASH_GATEWAY_URL;
if (!validGatewayKey(key) || !url) throw new Error('Configure FLASH_GATEWAY_KEY e FLASH_GATEWAY_URL no ambiente.');
const endpoint = new URL(url);
if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !endpoint.pathname.endsWith('/flash-api-gateway-secure')) {
  throw new Error('URL do gateway cifrado inválida.');
}
const request = createGatewayRequest('core', '__probe__', {});
const result = await fetch(endpoint, {
  method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
  headers: {'Content-Type':'application/json', Accept:'application/json'},
  body: JSON.stringify({jwe:sealGatewayMessage(key,'request',request)}),
});
if (result.status !== 200) throw new Error('Gateway retornou HTTP ' + result.status + '.');
const data = validateGatewayResponse(openGatewayMessage(key,'response',(await result.json()).jwe),request.requestId);
if (data.statusCode !== 400 || data.payload?.error !== 'FLASH_GATEWAY_REQUEST_REJECTED') {
  throw new Error('Resposta autenticada inesperada.');
}
console.log('OK: comunicação JWE bidirecional autenticada; nenhuma chamada à API Flash.');
