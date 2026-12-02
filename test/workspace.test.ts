import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../src/server/http.ts";
import { compile, digest, drawing, hit, previous } from "../src/drawings/catalog.ts";
import type { EditionInput } from "../src/drawings/catalog.ts";
import { identity, inverse, overlaps, transform } from "../src/geometry/plan.ts";
import { Store } from "../src/server/store.ts";
import type { Seed } from "../src/server/store.ts";
import { basis, closure } from "../src/review/assessment.ts";

const seed: Seed = JSON.parse(await readFile(new URL("../fixtures/north-hall.json", import.meta.url), "utf8"));

test("registered geometry yields stable fingerprints and site-coordinate hits", () => {
  const catalog = seed.drawings.map(compile);
  const current = drawing(catalog, "A101", "r2")!;
  const prior = previous(catalog, current)!;
  const wall = current.parts.find(part => part.id === "wall-n")!;
  assert.notDeepEqual(current.matrix, identity);
  assert.deepEqual(transform(inverse(current.matrix), wall.siteOutline[0]), wall.outline[0]);
  assert.equal(wall.fingerprint, prior.parts.find(part => part.id === "wall-n")!.fingerprint);
  assert.deepEqual(hit(current, [52, 22], new Set(["walls"])).map(part => part.id), ["wall-n"]);
  assert.deepEqual(hit(current, [52, 22], new Set(["grid"])), []);
  assert.deepEqual(hit(current, [60, 58], new Set(["walls"])), []);
  assert.equal(overlaps([[0, 0], [1, 0], [1, 1]], [[1, 0], [2, 0], [1, 1]]), false);
  const invalid: EditionInput = structuredClone(seed.drawings[0]);
  invalid.controls[2].site = [1, 130];
  assert.throws(() => compile(invalid), /inconsistent/);
});

test("split part IDs cannot retain approval and closure exposes pinned dependencies", async t => {
  const folder = await mkdtemp(join(tmpdir(), "sheetverdict-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const store = new Store(join(folder, "workspace.json"), seed);
  const state = store.snapshot();
  const current = drawing(state.catalog, "A101", "r2")!;
  const find = (id: string) => current.parts.find(part => part.id === id)!;
  assert.equal(basis(state, current, find("wall-n"))?.target.edition, "r1");
  assert.equal(basis(state, current, find("core")), undefined);
  assert.equal(basis(state, current, find("core-e")), undefined);
  assert.deepEqual(closure(state).blockers.filter(row => row.kind === "review").map(row => row.at).sort(),
    ["A101/r2/core", "A101/r2/core-e"]);
  assert.equal(closure(state).clashes.length, 2);

  store.apply("select", { generation: state.generation, sheet: "A101", edition: "r1" });
  assert.ok(closure(store.snapshot()).blockers.some(row => row.kind === "inactive-reference" &&
    row.path.join(":") === "M101/r1/grille:A101/r2/wall-n"));
});

test("HTTP issues the reviewed generation and reopens immutable package evidence", async t => {
  const folder = await mkdtemp(join(tmpdir(), "sheetverdict-"));
  const file = join(folder, "workspace.json");
  const app = createApp(file);
  await new Promise<void>(resolve => app.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise<void>((resolve, reject) => app.close(error => error ? reject(error) : resolve()));
    await rm(folder, { recursive: true, force: true });
  });
  const bound = app.address();
  assert.ok(bound && typeof bound === "object");
  const origin = `http://127.0.0.1:${bound.port}`;
  const get = (path: string) => fetch(origin + path).then(response => response.json());
  const post = (path: string, body: object) => fetch(origin + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
  assert.match(await fetch(origin).then(response => response.text()), /Drawing workbench/);
  const initial = await get("/api/preview");
  let generation = initial.generation;
  assert.equal((await post("/api/issue", { generation })).status, 400);
  assert.equal((await get("/api/preview")).generation, generation);
  assert.deepEqual((await get("/api/hit?sheet=A101&edition=r2&layer=walls&x=52&y=22")).parts
    .map((part: { id: string }) => part.id), ["wall-n"]);

  async function command(path: string, body: object) {
    const response = await post(path, { ...body, generation });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    generation = result.generation;
    return result;
  }

  for (const row of initial.rows.filter((row: { review?: unknown }) => !row.review)) {
    await command("/api/review", {
      target: row.target, fingerprint: row.part.fingerprint, decision: "accepted", note: "Checked split clearance"
    });
  }
  for (const clash of initial.clashes) {
    await command("/api/resolve", { clash: clash.id, note: "Confirmed coordinated opening" });
  }
  assert.equal((await post("/api/issue", { generation: initial.generation })).status, 409);
  assert.equal((await get("/api/preview")).canIssue, true);
  const expectedGeneration = generation;
  const { issued } = await command("/api/issue", {});
  const path = `/api/releases/${issued}`;
  const { id, ...evidence } = await get(path);
  assert.equal(id, digest(evidence));
  assert.equal(evidence.generation, expectedGeneration);
  assert.ok((await get(`${path}/evidence`)).some((row: { at: string; basis: string }) =>
    row.at === "A101/r2/wall-n" && row.basis === "A101/r1/wall-n"));

  await command("/api/select", { sheet: "M101", edition: "r2" });
  assert.deepEqual(await get(path), { id, ...evidence });
  assert.equal(new Store(file, seed).snapshot().packages[0].id, id);
  assert.equal(new Store(file, seed).snapshot().active.M101, "r2");
});
