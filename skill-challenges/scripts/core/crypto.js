/**
 * At-rest encryption for GM-only challenge data (WebCrypto AES-GCM, available in browsers and Node).
 * Foundry sends world documents to every connected client, so the stored library and runs are encrypted with a
 * key held in the GMs' user-scoped settings. Players' clients only ever receive the opaque envelope.
 */
const enc = new TextEncoder();
const dec = new TextDecoder();

function b64(bytes) {
  let s = "";
  const arr = new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i += 0x8000) s += String.fromCharCode(...arr.subarray(i, i + 0x8000));
  return btoa(s);
}

function unb64(str) {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function generateKey() {
  const raw = globalThis.crypto.getRandomValues(new Uint8Array(32));
  return b64(raw);
}

async function importKey(keyB64) {
  return globalThis.crypto.subtle.importKey("raw", unb64(keyB64), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

/** A short fingerprint lets the module tell "wrong key" from "corrupt data" without revealing the key. */
export async function fingerprint(keyB64) {
  const h = await globalThis.crypto.subtle.digest("SHA-256", unb64(keyB64));
  return b64(h).slice(0, 12);
}

export async function seal(keyB64, value) {
  const key = await importKey(keyB64);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(JSON.stringify(value)));
  return { v: 1, alg: "AES-GCM", fp: await fingerprint(keyB64), iv: b64(iv), ct: b64(ct) };
}

export async function open(keyB64, envelope) {
  if (!envelope) return null;
  if (envelope.alg === "none") return envelope.data;
  const key = await importKey(keyB64);
  const pt = await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(envelope.iv) }, key, unb64(envelope.ct));
  return JSON.parse(dec.decode(pt));
}

export function plain(value) {
  return { v: 1, alg: "none", data: value };
}
