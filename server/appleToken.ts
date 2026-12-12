import { createPrivateKey, sign } from "node:crypto";

const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

export function appleDeveloperToken(opts: {
  teamId: string;
  keyId: string;
  privateKeyPem: string;
  lifetimeSeconds?: number;
  origin?: string;
}): string {
  const iat = Math.floor(Date.now() / 1000);
  const header = b64({ alg: "ES256", kid: opts.keyId });
  const payload = b64({ iss: opts.teamId, iat, exp: iat + (opts.lifetimeSeconds ?? 12 * 3600), ...(opts.origin && { origin: [opts.origin] }) });
  const signature = sign("sha256", Buffer.from(`${header}.${payload}`), {
    key: createPrivateKey(opts.privateKeyPem),
    dsaEncoding: "ieee-p1363",
  });
  return `${header}.${payload}.${signature.toString("base64url")}`;
}
