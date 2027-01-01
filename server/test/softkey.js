// Программный «Face ID» для проверок: настоящая подпись ES256 и настоящий формат WebAuthn, только ключ лежит в памяти.
import crypto from 'node:crypto';
const b64 = (b) => Buffer.from(b).toString('base64url'), sha = (x) => crypto.createHash('sha256').update(x).digest();
const head = (t, n) => (n < 24 ? Buffer.from([t << 5 | n]) : n < 256 ? Buffer.from([t << 5 | 24, n]) : Buffer.from([t << 5 | 25, n >> 8, n & 255]));
function cbor(x) {
  if (typeof x === 'number') return x >= 0 ? head(0, x) : head(1, -1 - x);
  if (typeof x === 'string') return Buffer.concat([head(3, Buffer.byteLength(x)), Buffer.from(x)]);
  if (Buffer.isBuffer(x)) return Buffer.concat([head(2, x.length), x]);
  const e = x instanceof Map ? [...x] : Object.entries(x); return Buffer.concat([head(5, e.length), ...e.flatMap(([k, v]) => [cbor(k), cbor(v)])]);
}
export function softKey({ origin = 'http://localhost', rp = 'localhost', uv = true } = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }), j = publicKey.export({ format: 'jwk' }), id = crypto.randomBytes(20);
  let n = 0; const cnt = () => { const b = Buffer.alloc(4); b.writeUInt32BE(++n); return b; }, me = { origin, rp, uv, id: b64(id) };
  const cd = (type, challenge) => Buffer.from(JSON.stringify({ type, challenge, origin: me.origin, crossOrigin: false }));
  me.create = (o) => {
    const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(j.x, 'base64url')], [-3, Buffer.from(j.y, 'base64url')]]));
    const ad = Buffer.concat([sha(me.rp), Buffer.from([me.uv ? 0x45 : 0x41]), cnt(), Buffer.alloc(16), Buffer.from([0, id.length]), id, cose]);
    return { id: b64(id), rawId: b64(id), type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: b64(cd('webauthn.create', o.challenge)), attestationObject: b64(cbor({ fmt: 'none', attStmt: {}, authData: ad })), transports: ['internal'] } };
  };
  me.get = (o) => {
    const c = cd('webauthn.get', o.challenge), ad = Buffer.concat([sha(me.rp), Buffer.from([me.uv ? 5 : 1]), cnt()]);
    return { id: b64(id), rawId: b64(id), type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: b64(c), authenticatorData: b64(ad), signature: b64(crypto.sign('sha256', Buffer.concat([ad, sha(c)]), privateKey)) } };
  };
  return me;
}
