import {
  randomBytes,
  createCipheriv,
  createDecipheriv,
  createHash,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
export const randomToken = () => randomBytes(32).toString("base64url");
export const tokenDigest = (s: string) => createHash("sha256").update(s).digest("hex");
const aad = (id: string, v: number) => Buffer.from(JSON.stringify([id, v]));
export function encrypt(key: Buffer, id: string, keyVersion: number, value: string) {
  const nonce = randomBytes(12),
    c = createCipheriv("aes-256-gcm", key, nonce);
  c.setAAD(aad(id, keyVersion));
  return {
    nonce,
    keyVersion,
    ciphertext: Buffer.concat([c.update(value, "utf8"), c.final()]),
    authTag: c.getAuthTag(),
  };
}
export function decrypt(
  key: Buffer,
  id: string,
  s: { nonce: Uint8Array; keyVersion: number; ciphertext: Uint8Array; authTag: Uint8Array },
) {
  const d = createDecipheriv("aes-256-gcm", key, s.nonce, { authTagLength: 16 });
  d.setAAD(aad(id, s.keyVersion));
  d.setAuthTag(s.authTag);
  return Buffer.concat([d.update(s.ciphertext), d.final()]).toString("utf8");
}
const derive = (password: string, salt: string) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 ** 2 }, (e, b) =>
      e ? reject(e) : resolve(b),
    ),
  );
export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  return ["scrypt", salt, (await derive(password, salt)).toString("hex")].join("$");
}
export async function verifyPassword(password: string, hash: string) {
  if (!/^scrypt\$[a-f0-9]{32}\$[a-f0-9]{64}$/.test(hash)) return false;
  const [, salt, digest] = hash.split("$");
  return timingSafeEqual(await derive(password, salt), Buffer.from(digest, "hex"));
}
