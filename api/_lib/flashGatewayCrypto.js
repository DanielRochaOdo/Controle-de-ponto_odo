import * as crypto from 'node:crypto';
import { promisify } from 'node:util';

// Native Crypto v2 wire format, n8n 2.50.8: version, salt, IV, tag, ciphertext.
const scrypt = promisify(crypto.scrypt);
const options = { N: 65536, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
export const REQUEST_LIMIT = 32768;
export const RESPONSE_LIMIT = 16 * 1024 * 1024;
const TTL = 60000;
const SKEW = 15000;
const PROTOCOL = 2;

export function validGatewayKey(secret) {
  return typeof secret === 'string' && /^[0-9a-fA-F]{64}$/.test(secret);
}

export function deriveGatewayCredentials(secret) {
  if (!validGatewayKey(secret)) throw new Error('Invalid gateway master key');
  const derive = label => Buffer.from(crypto.hkdfSync(
    'sha256', Buffer.from(secret, 'hex'), Buffer.from('flash-gateway-native-v2'),
    Buffer.from(label), 32,
  )).toString('hex');
  return { request: derive('request'), response: derive('response'), auth: derive('auth') };
}

function passphrase(secret, direction) {
  if (!['request', 'response'].includes(direction)) throw new Error('Invalid direction');
  return deriveGatewayCredentials(secret)[direction];
}

function strictDecode(value, limit) {
  if (typeof value !== 'string' || value.length > limit || value.length < 64 ||
      value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new Error('Invalid ciphertext');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value || bytes.length <= 45 || bytes[0] !== 1) {
    throw new Error('Invalid ciphertext format');
  }
  return bytes;
}

export async function sealGatewayMessage(secret, direction, payload) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = await scrypt(passphrase(secret, direction), salt, 32, options);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  const result = Buffer.concat([Buffer.from([1]), salt, iv, cipher.getAuthTag(), ciphertext]).toString('base64');
  if (result.length > (direction === 'request' ? REQUEST_LIMIT : RESPONSE_LIMIT)) {
    throw new Error('Gateway message too large');
  }
  return result;
}

export async function openGatewayMessage(secret, direction, value) {
  const bytes = strictDecode(value, direction === 'request' ? REQUEST_LIMIT : RESPONSE_LIMIT);
  const key = await scrypt(passphrase(secret, direction), bytes.subarray(1, 17), 32, options);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(17, 29), { authTagLength: 16 });
  decipher.setAuthTag(bytes.subarray(29, 45));
  const plaintext = Buffer.concat([decipher.update(bytes.subarray(45)), decipher.final()]);
  const payload = JSON.parse(plaintext.toString('utf8'));
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Invalid payload');
  return payload;
}

export function createGatewayRequest(target, path, query) {
  const issuedAt = Date.now();
  return { version: PROTOCOL, requestId: crypto.randomUUID(), issuedAt, expiresAt: issuedAt + TTL, target, path, query };
}

export function validateGatewayRequest(request, now = Date.now()) {
  if (request?.version !== PROTOCOL || typeof request.requestId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(request.requestId) ||
      !Number.isSafeInteger(request.issuedAt) || !Number.isSafeInteger(request.expiresAt) ||
      request.expiresAt !== request.issuedAt + TTL ||
      request.issuedAt > now + SKEW || now > request.expiresAt) {
    throw new Error('Expired or invalid request');
  }
}

export function gatewayMac(secret, issuedAt, ciphertext) {
  return crypto.createHmac('sha256', deriveGatewayCredentials(secret).auth)
    .update('flash-gateway-v2\n' + issuedAt + '\n' + ciphertext, 'utf8').digest('hex');
}

export async function createGatewayEnvelope(secret, request) {
  validateGatewayRequest(request);
  const ciphertext = await sealGatewayMessage(secret, 'request', request);
  return { version: PROTOCOL, issuedAt: request.issuedAt, ciphertext,
    mac: gatewayMac(secret, request.issuedAt, ciphertext) };
}

// Offline regression-test implementation of the gateway's receive path.
export async function openGatewayEnvelope(secret, envelope, now = Date.now()) {
  if (envelope?.version !== PROTOCOL || !Number.isSafeInteger(envelope.issuedAt) ||
      envelope.issuedAt > now + SKEW || now > envelope.issuedAt + TTL ||
      typeof envelope.mac !== 'string' || !/^[0-9a-f]{64}$/.test(envelope.mac)) {
    throw new Error('Invalid request envelope');
  }
  strictDecode(envelope.ciphertext, REQUEST_LIMIT);
  const expected = gatewayMac(secret, envelope.issuedAt, envelope.ciphertext);
  if (!crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(envelope.mac, 'hex'))) {
    throw new Error('Invalid MAC');
  }
  const request = await openGatewayMessage(secret, 'request', envelope.ciphertext);
  validateGatewayRequest(request, now);
  if (request.issuedAt !== envelope.issuedAt) throw new Error('Mismatched request timestamp');
  return request;
}

export function validateGatewayResponse(response, requestId) {
  if (response?.version !== PROTOCOL || response.requestId !== requestId ||
      !Number.isInteger(response.statusCode) || response.statusCode < 200 ||
      response.statusCode > 599 || !Object.prototype.hasOwnProperty.call(response, 'payload')) {
    throw new Error('Unbound or invalid response');
  }
  return response;
}
