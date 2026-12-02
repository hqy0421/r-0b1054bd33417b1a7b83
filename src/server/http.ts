import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { resolve as filesystemPath } from "node:path";
import { pathToFileURL } from "node:url";
import { drawing, hit, previous } from "../drawings/catalog.ts";
import { prepare, manifest, evidenceIndex } from "../release/package.ts";
import { Store, StaleGeneration } from "./store.ts";
import type { Command, Seed } from "./store.ts";

const seed = JSON.parse(readFileSync(new URL("../../fixtures/north-hall.json", import.meta.url), "utf8")) as Seed;

const assets = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/style.css", ["style.css", "text/css; charset=utf-8"]]
]);

function json(res: ServerResponse, status: number, body: unknown, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 2 * 1024 * 1024) throw new Error("Plan payload exceeds 2 MiB");
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Expected a JSON object");
  return body as Record<string, unknown>;
}

const commands = new Set(["/api/import", "/api/select", "/api/review", "/api/resolve", "/api/issue"]);

export function createApp(file: string) {
  const store = new Store(file, seed);
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const { pathname, searchParams } = url;
    try {
      if (req.method === "GET") {
        const asset = assets.get(pathname);
        if (asset) {
          const data = readFileSync(new URL(`../workbench/${asset[0]}`, import.meta.url));
          res.writeHead(200, { "Content-Type": asset[1] });
          res.end(data);
          return;
        }

        const state = store.snapshot();
        if (pathname === "/api/workspace") {
          const { catalog, active, generation } = state;
          return json(res, 200, {
            catalog: catalog.map(({ sheet, option, edition, title, discipline }) =>
              ({ sheet, option, edition, title, discipline })),
            active, generation, packages: manifest(state.packages)
          });
        }
        if (pathname === "/api/preview") return json(res, 200, prepare(state, state.generation));
        if (pathname === "/api/drawing" || pathname === "/api/hit") {
          const found = drawing(state.catalog, searchParams.get("sheet") ?? "",
            searchParams.get("edition") ?? "", searchParams.get("option") ?? "A");
          if (!found) return json(res, 404, { error: "Drawing edition not found" });
          if (pathname === "/api/drawing") {
            return json(res, 200, { drawing: found, previous: previous(state.catalog, found) });
          }
          const coords = [searchParams.get("x"), searchParams.get("y")];
          if (coords.some(value => value === null || value.trim() === "" || !Number.isFinite(Number(value)))) {
            return json(res, 400, { error: "Site point required" });
          }
          return json(res, 200, { parts: hit(found, [Number(coords[0]), Number(coords[1])],
            new Set(searchParams.getAll("layer"))) });
        }
        const packagePath = /^\/api\/releases\/([a-f\d]{64})(\/evidence)?$/.exec(pathname);
        if (packagePath) {
          const record = state.packages.find(pkg => pkg.id === packagePath[1]);
          if (!record) return json(res, 404, { error: "Release not found" });
          if (packagePath[2]) return json(res, 200, evidenceIndex(record));
          return json(res, 200, record, { "Content-Disposition": `attachment; filename="sheetverdict-${record.id.slice(0, 12)}.json"` });
        }
      } else if (req.method === "POST" && commands.has(pathname)) {
        const body = await readBody(req);
        return json(res, 200, store.apply(pathname.slice(5) as Command, body));
      }
      return json(res, 404, { error: "Unknown workbench route" });
    } catch (error) {
      const failure = error instanceof Error ? error.message : "Request failed";
      if (error instanceof StaleGeneration) return json(res, 409, { error: failure });
      const ioFailure = error instanceof Error && "code" in error && typeof error.code === "string";
      return json(res, ioFailure ? 500 : 400, { error: ioFailure ? "Workspace storage is unavailable" : failure });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(filesystemPath(process.argv[1])).href) {
  const port = Number(process.env.PORT ?? 4177);
  const stateFile = filesystemPath(process.env.SHEETVERDICT_STATE ?? "var/workspace.json");
  createApp(stateFile).listen(port, "127.0.0.1", () => {
    console.log(`SheetVerdict listening at http://127.0.0.1:${port}`);
  });
}
