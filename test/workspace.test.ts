import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../src/server/http.ts";
import { compile, digest, drawing, hit, identity as designId, key, previous } from "../src/drawings/catalog.ts";
import type { EditionInput } from "../src/drawings/catalog.ts";
import { identity, inverse, overlaps, transform } from "../src/geometry/plan.ts";
import { Store } from "../src/server/store.ts";
import type { Seed } from "../src/server/store.ts";
import { basis, clashes, closure } from "../src/review/assessment.ts";
import { evidenceIndex, issue } from "../src/release/package.ts";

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
    ["A101/A/r2/core", "A101/A/r2/core-e"]);
  assert.equal(closure(state).clashes.length, 2);

  store.apply("select", { generation: state.generation, sheet: "A101", edition: "r1" });
  assert.ok(closure(store.snapshot()).blockers.some(row => row.kind === "inactive-reference" &&
    row.path.join(":") === "M101/A/r1/grille:A101/A/r2/wall-n"));
});

test("HTTP issues the reviewed generation and reopens immutable package evidence", async t => {  const folder = await mkdtemp(join(tmpdir(), "sheetverdict-"));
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
    row.at === "A101/A/r2/wall-n" && row.basis === "A101/A/r1/wall-n"));

  await command("/api/select", { sheet: "M101", edition: "r2" });
  assert.deepEqual(await get(path), { id, ...evidence });
  assert.equal(new Store(file, seed).snapshot().packages[0].id, id);
  assert.equal(Object.values(new Store(file, seed).snapshot().active).includes("r2"), true);
});

function optionSeed(): Seed {
  const alternate: EditionInput = structuredClone(seed.drawings.find(item => item.sheet === "A101" && item.edition === "r2")!);
  alternate.option = "B";
  return { drawings: [...structuredClone(seed.drawings), alternate], active: { ...seed.active }, accepted: [...seed.accepted] };
}

test("two design options for one sheet share external editions without merging", () => {
  const catalog = optionSeed().drawings.map(compile);
  const optionA = drawing(catalog, "A101", "r2", "A")!;
  const optionB = drawing(catalog, "A101", "r2", "B")!;
  assert.notEqual(optionA, optionB);
  assert.equal(optionA.edition, optionB.edition);
  assert.equal(designId(optionB), "A101/B/r2");
  assert.equal(optionB.parts.find(part => part.id === "wall-n")!.fingerprint,
    optionA.parts.find(part => part.id === "wall-n")!.fingerprint);
});

test("approval inheritance stays inside a design option", () => {
  const seed = optionSeed();
  const catalog = seed.drawings.map(compile);
  const optionA = drawing(catalog, "A101", "r2", "A")!;
  const optionB = drawing(catalog, "A101", "r2", "B")!;
  const state = { catalog, active: { "A101/A": "r2" }, reviews: [], resolutions: [] };
  assert.equal(basis(state, optionA, optionA.parts.find(part => part.id === "wall-n")!), undefined);
  assert.equal(basis(state, optionB, optionB.parts.find(part => part.id === "wall-n")!), undefined);
});

test("a cross-sheet reference cannot borrow the approving option", () => {
  const seed = optionSeed();
  const catalog = seed.drawings.map(compile);
  const reviews = seed.accepted.map((ref, index) => {
    const sheet = drawing(catalog, ref.sheet, ref.edition)!;
    const part = sheet.parts.find(candidate => candidate.id === ref.component)!;
    return {
      serial: index + 1,
      target: { sheet: sheet.sheet, option: sheet.option, edition: sheet.edition, component: part.id },
      fingerprint: part.fingerprint, decision: "accepted" as const, note: "Seed"
    };
  });
  const mepB = { ...structuredClone(catalog.find(item => item.sheet === "M101" && item.edition === "r1")!), option: "B" };
  mepB.parts.find(part => part.id === "grille")!.refs = [{ sheet: "A101", option: "B", edition: "r2", component: "wall-n" }];
  catalog.push(compile(mepB));
  const state = { catalog, active: { "A101/B": "r2", "M101/B": "r1" }, reviews, resolutions: [] };
  const sheet = catalog.find(item => designId(item) === "M101/B/r1")!;
  const part = sheet.parts.find(candidate => candidate.id === "grille")!;
  assert.equal(basis(state, sheet, part), undefined);
  assert.ok(closure(state).blockers.some(row => row.kind === "review" &&
    row.at === key({ sheet: "A101", option: "B", edition: "r2", component: "wall-n" })));
});

test("one sheet publishes a single design option and packages keep their own", () => {
  const mep = { ...structuredClone(seed.drawings.find(item => item.sheet === "M101" && item.edition === "r1")!), option: "B" };
  const catalog = [mep, structuredClone(seed.drawings.find(item => item.sheet === "M101" && item.edition === "r1")!)].map(compile);
  for (const sheet of catalog) for (const part of sheet.parts) part.refs = [];
  const parts = catalog.flatMap(sheet => sheet.parts);
  const state = {
    catalog,
    active: { "M101/A": "r1" },
    reviews: parts.map((part, index) => ({
      serial: index + 1, target: { sheet: "M101", option: catalog.find(sheet => sheet.parts.includes(part))!.option,
        edition: "r1", component: part.id }, fingerprint: part.fingerprint, decision: "accepted" as const, note: "Seed"
    })),
    resolutions: []
  };
  const optionA = issue({ ...state, active: { "M101/A": "r1" } }, 1, "2026-12-02T00:00:00.000Z");
  const optionB = issue({ ...state, active: { "M101/B": "r1" } }, 2, "2026-12-02T00:00:00.000Z");
  assert.equal(evidenceIndex(optionA).every(row => row.at.startsWith("M101/A/r1")), true);
  assert.equal(evidenceIndex(optionB).every(row => row.at.startsWith("M101/B/r1")), true);
  assert.notEqual(optionA.id, optionB.id);
});

test("selecting one option of a sheet retires the other option's references", async t => {
  const folder = await mkdtemp(join(tmpdir(), "sheetverdict-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const alternate = structuredClone(seed.drawings.find(item => item.sheet === "A101" && item.edition === "r2")!);
  alternate.option = "B";
  const store = new Store(join(folder, "workspace.json"),
    { drawings: [...structuredClone(seed.drawings), alternate], active: { ...seed.active }, accepted: [...seed.accepted] });
  const state = store.snapshot();
  store.apply("select", { generation: state.generation, sheet: "A101", option: "B", edition: "r2" });
  const selected = store.snapshot().active;
  assert.deepEqual(Object.keys(selected).filter(key => key.startsWith("A101/")), ["A101/B"]);
  assert.ok(closure(store.snapshot()).blockers.filter(row => row.kind === "inactive-reference")
    .every(row => !row.path.join(":").includes("A101/B/")));
});

test("legacy workspaces are migrated onto the default design option", async t => {
  const folder = await mkdtemp(join(tmpdir(), "sheetverdict-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "workspace.json");
  const workbook = new Store(file, seed).snapshot();
  const legacy = structuredClone(workbook);
  const raw = legacy as unknown as Record<string, unknown>;
  for (const sheet of legacy.catalog) delete (sheet as { option?: string }).option;
  (raw.active as Record<string, string>) = { ...seed.active };
  for (const review of legacy.reviews) delete (review.target as { option?: string }).option;
  legacy.packages = [];
  await writeFile(file, JSON.stringify(legacy));
  const migrated = new Store(file, seed).snapshot();
  assert.deepEqual(migrated.active, { "A101/A": "r2", "M101/A": "r1", "S101/A": "r1" });
  assert.deepEqual(migrated.reviews.map(review => review.target.option), Array(7).fill("A"));
  assert.equal(closure(migrated).clashes.length, 2);
});

