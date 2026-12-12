import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { httpFetch } from "../src/http";

/** A stand-in site: /moved redirects into /api/, anything else answers with the path asked for. */
let server: Server;
let base = "";
const asked: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    asked.push(req.url ?? "");
    if (req.url === "/moved") return void res.writeHead(302, { location: "/api/trpc/units.list" }).end();
    res.writeHead(200, { "content-type": "text/plain" }).end(`page ${req.url}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((done) => {
    server.close(() => done());
    server.closeAllConnections();
  });
});

describe("httpFetch and redirects", () => {
  it("follows a redirect unless asked not to", async () => {
    asked.length = 0;
    const res = await httpFetch(`${base}/moved`);
    expect([res.status, await res.text()]).toEqual([200, "page /api/trpc/units.list"]);
    expect(asked).toEqual(["/moved", "/api/trpc/units.list"]);
  });

  it("asked for 'manual', hands back the redirect and never asks where it points", async () => {
    asked.length = 0;
    const res = await httpFetch(`${base}/moved`, { redirect: "manual" });
    expect([res.status, res.headers.get("location")]).toEqual([302, "/api/trpc/units.list"]);
    expect(asked).toEqual(["/moved"]);
  });
});
