const encoder = new TextEncoder();
const decoder = new TextDecoder();
const random = length => crypto.getRandomValues(new Uint8Array(length));

function encode(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 16384) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
  }
  return btoa(binary);
}

function decode(encoded) {
  return Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
}

// A non-exportable installation key binds the local PIN to this browser.
async function installationKey(create) {
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open("pauta-installation", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("keys");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    const generated = create && await crypto.subtle.generateKey(
      { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("keys", "readwrite");
      const store = tx.objectStore("keys");
      const request = store.get("device");
      let key;
      request.onsuccess = () => {
        key = request.result || generated;
        if (!request.result && generated) store.add(generated, "device");
      };
      tx.oncomplete = () => key ? resolve(key) : reject(Error("Chave local indisponível."));
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

export const freshSalt = () => encode(random(16));

export async function derive(secret, salt, local = false, create = false) {
  let bytes = encoder.encode(secret);
  if (local) bytes = await crypto.subtle.sign("HMAC", await installationKey(create), bytes);
  const material = await crypto.subtle.importKey("raw", bytes, "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: decode(salt), iterations: 600000, hash: "SHA-256" },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function seal(key, salt, type, value) {
  const iv = random(12);
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(type) },
    key, encoder.encode(JSON.stringify(value)));
  return { type, version: 1, salt, iv: encode(iv), data: encode(new Uint8Array(encrypted)) };
}

export function checkEnvelope(box, type) {
  if (box?.type !== type || box.version !== 1 || typeof box.data !== "string" ||
      typeof box.iv !== "string" || typeof box.salt !== "string" ||
      decode(box.iv).length !== 12 || decode(box.salt).length !== 16) {
    throw Error("Formato de arquivo inválido.");
  }
}

export async function unseal(key, box) {
  const bytes = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: decode(box.iv), additionalData: encoder.encode(box.type) },
    key, decode(box.data));
  return JSON.parse(decoder.decode(bytes));
}
