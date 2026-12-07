import * as crypto from 'node:crypto';

// Protocol v1: compact JWE, direct AES-256-GCM. Derive independent direction keys.
export const REQUEST_LIMIT = 32768;
export const RESPONSE_LIMIT = 16 * 1024 * 1024;
const TTL = 60000;
const SKEW = 15000;

export function validGatewayKey(secret) {
  return typeof secret === 'string' && /^[0-9a-fA-F]{64}$/.test(secret);
}

function directionKey(secret, direction) {
  if (!validGatewayKey(secret) || !['request', 'response'].includes(direction)) {
    throw new Error('Invalid gateway key or direction');
  }
  return Buffer.from(crypto.hkdfSync(
    'sha256', Buffer.from(secret, 'hex'), Buffer.from('flash-gateway-v1', 'utf8'),
    Buffer.from(direction, 'utf8'), 32,
  ));
}

function protectedHeader(direction) {
  return Buffer.from(JSON.stringify({
    alg: 'dir', enc: 'A256GCM', typ: 'flash-gateway-v1-' + direction,
  }), 'utf8').toString('base64url');
}

function strictDecode(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error('Invalid base64url');
  }
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.toString('base64url') !== value) throw new Error('Noncanonical base64url');
  return decoded;
}

export function sealGatewayMessage(secret, direction, payload) {
  const key = directionKey(secret, direction);
  const header = protectedHeader(direction);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(header, 'ascii'));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  const result = [header, '', iv.toString('base64url'), ciphertext.toString('base64url'),
    cipher.getAuthTag().toString('base64url')].join('.');
  const limit = direction === 'request' ? REQUEST_LIMIT : RESPONSE_LIMIT;
  if (result.length > limit) throw new Error('Gateway message too large');
  return result;
}

export function openGatewayMessage(secret, direction, value) {
  const limit = direction === 'request' ? REQUEST_LIMIT : RESPONSE_LIMIT;
  if (typeof value !== 'string' || value.length > limit) throw new Error('Invalid envelope');
  const parts = value.split('.');
  if (parts.length !== 5 || parts[0] !== protectedHeader(direction) || parts[1] !== '') {
    throw new Error('Invalid JWE protected header');
  }
  const iv = strictDecode(parts[2]);
  const ciphertext = strictDecode(parts[3]);
  const tag = strictDecode(parts[4]);
  if (iv.length !== 12 || tag.length !== 16) throw new Error('Invalid IV or tag');
  const decipher = crypto.createDecipheriv('aes-256-gcm', directionKey(secret, direction), iv, { authTagLength: 16 });
  decipher.setAAD(Buffer.from(parts[0], 'ascii'));
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const payload = JSON.parse(plaintext.toString('utf8'));
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Invalid payload');
  return payload;
}

export function createGatewayRequest(target, path, query) {
  const issuedAt = Date.now();
  return { requestId: crypto.randomUUID(), issuedAt, expiresAt: issuedAt + TTL, target, path, query };
}

export function validateGatewayRequest(request, now = Date.now()) {
  if (typeof request?.requestId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(request.requestId) ||
      !Number.isSafeInteger(request.issuedAt) || !Number.isSafeInteger(request.expiresAt) ||
      request.expiresAt !== request.issuedAt + TTL ||
      request.issuedAt > now + SKEW || now > request.expiresAt) {
    throw new Error('Expired or invalid request');
  }
}

export function validateGatewayResponse(response, requestId) {
  if (response?.requestId !== requestId || !Number.isInteger(response.statusCode) ||
      response.statusCode < 200 || response.statusCode > 599 ||
      !Object.prototype.hasOwnProperty.call(response, 'payload')) {
    throw new Error('Unbound or invalid response');
  }
  return response;
}
