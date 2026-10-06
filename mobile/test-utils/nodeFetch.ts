/// <reference types="node" />
import { randomBytes } from "crypto";
import fs from "fs";
import http from "http";
import { fileURLToPath } from "url";

/**
 * Live tests only. jest-expo replaces global fetch with a stub of Expo's native fetch, so real HTTP
 * needs Node's http module. Covers exactly what services/api uses: method, headers, a string body or
 * a React Native style FormData (see RNFormData) -> status, ok, json().
 */
export function installNodeFetch() {
  globalThis.fetch = ((url: string, init: { method: string; headers: Record<string, string>; body?: unknown }) =>
    new Promise((resolve, reject) => {
      let body: string | Buffer | undefined = init.body as string | undefined;
      const headers = { ...init.headers };
      if (init.body instanceof RNFormData) {
        const boundary = `----rn${randomBytes(8).toString("hex")}`;
        body = init.body.encode(boundary);
        headers["Content-Type"] = `multipart/form-data; boundary=${boundary}`;
      }
      // agent: false = a fresh connection per request. Node's default agent reuses keep-alive sockets,
      // which uvicorn closes after 5s idle; a test that pauses (e.g. a CLI call) would then hit ECONNRESET.
      const req = http.request(url, { method: init.method, headers, agent: false }, (res) => {
        let text = "";
        res.on("data", (c) => (text += c));
        res.on("end", () => resolve({
          status: res.statusCode!, ok: res.statusCode! >= 200 && res.statusCode! < 300,
          json: async () => JSON.parse(text),
        } as Response));
      });
      req.on("error", reject);
      if (body) req.write(body);
      req.end();
    })) as unknown as typeof fetch;
}

type Part = { fieldName: string; string?: string; uri?: string; name?: string; type?: string };

/**
 * React Native's FormData semantics in Node: a file part is `{ uri, name, type }` and the networking
 * layer reads the file from its uri when sending. Install with `globalThis.FormData = RNFormData` so
 * the app's own upload code (services/finance uploadForm) runs unchanged.
 */
export class RNFormData {
  private parts: Part[] = [];
  append(fieldName: string, value: string | { uri: string; name: string; type: string }) {
    this.parts.push(typeof value === "string" ? { fieldName, string: value } : { fieldName, ...value });
  }
  getParts() { return this.parts; }
  encode(boundary: string): Buffer {
    const chunks: Buffer[] = [];
    for (const p of this.parts) {
      const head = p.uri
        ? `Content-Disposition: form-data; name="${p.fieldName}"; filename="${p.name}"\r\nContent-Type: ${p.type}\r\n`
        : `Content-Disposition: form-data; name="${p.fieldName}"\r\n`;
      chunks.push(Buffer.from(`--${boundary}\r\n${head}\r\n`));
      chunks.push(p.uri ? fs.readFileSync(fileURLToPath(p.uri)) : Buffer.from(p.string ?? ""));
      chunks.push(Buffer.from("\r\n"));
    }
    chunks.push(Buffer.from(`--${boundary}--\r\n`));
    return Buffer.concat(chunks);
  }
}
