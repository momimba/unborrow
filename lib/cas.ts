import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { BlobPreconditionFailedError, get, put } from "@vercel/blob";
import { check } from "./terms.ts";

export type Row = { version: string; ciphertext: string };
export type Backend = {
  read(): Promise<Row | undefined>;
  // False means another writer won. A transport failure may have committed.
  swap(expected: string | undefined, ciphertext: string): Promise<boolean>;
};

const bytes = (s: string) => Buffer.from(s, "base64url");

export function sealRecord(state: unknown, key: Buffer, name: string) {
  const iv = randomBytes(12);
  const seal = createCipheriv("aes-256-gcm", key, iv);
  seal.setAAD(Buffer.from(name));
  const body = Buffer.concat([seal.update(JSON.stringify(state)), seal.final()]);
  return [iv, seal.getAuthTag(), body].map(b => b.toString("base64url")).join(".");
}

export function openRecord(value: string, key: Buffer, name: string) {
  const fields = value.split(".");
  check(fields.length === 3, "Invalid sealed record.");
  const [iv, tag, body] = fields.map(bytes);
  const read = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  read.setAAD(Buffer.from(name));
  read.setAuthTag(tag);
  return JSON.parse(Buffer.concat([read.update(body), read.final()]).toString("utf8"));
}

export function privateBlob(path: string): Backend {
  return {
    async read() {
      const row = await get(path, {
        access: "private", useCache: false, abortSignal: AbortSignal.timeout(6000),
        headers: { "Accept-Encoding": "identity", "Cache-Control": "no-cache" },
      });
      if (!row) return;
      // Do not fetch a separate HEAD. This validator must belong to this body.
      check(row.statusCode === 200 && row.blob.etag && !/^W\//i.test(row.blob.etag) &&
        row.blob.etag === row.headers.get("etag") && row.blob.pathname === path, "Missing strong record version.");
      return { ciphertext: await new Response(row.stream).text(), version: row.blob.etag };
    },
    async swap(version, ciphertext) {
      try {
        await put(path, ciphertext, {
          access: "private", contentType: "application/octet-stream", addRandomSuffix: false,
          abortSignal: AbortSignal.timeout(6000),
          ...(version ? { ifMatch: version } : { allowOverwrite: false }),
        });
        return true;
      } catch (error) {
        if (error instanceof BlobPreconditionFailedError) return false;
        // A create-only collision can also be returned as a pathname conflict.
        if (version === undefined && error instanceof Error && /already exists/i.test(error.message)) return false;
        throw new Error("Record write outcome unknown.");
      }
    },
  };
}
