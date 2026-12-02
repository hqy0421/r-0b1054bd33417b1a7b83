import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { address, compile, drawing, id, resolve, target } from "../drawings/catalog.ts";
import type { EditionInput, Target } from "../drawings/catalog.ts";
import { activeDrawings, clashes } from "../review/assessment.ts";
import type { ReviewState } from "../review/assessment.ts";
import { issue } from "../release/package.ts";
import type { IssuedPackage } from "../release/package.ts";

export interface Workspace extends ReviewState {
  generation: number;
  packages: IssuedPackage[];
}
export interface Seed {
  drawings: EditionInput[];
  active: Record<string, string>;
  accepted: Target[];
}

export class StaleGeneration extends Error {
  constructor() { super("Workspace changed. Reload the candidate and try again."); }
}

function seedWorkspace(seed: Seed): Workspace {
  const catalog = seed.drawings.map(compile);
  if (new Set(catalog.map(item => `${item.sheet}/${item.edition}`)).size !== catalog.length) {
    throw new Error("Duplicate edition in initial catalog");
  }
  const reviews = seed.accepted.map((ref, index) => {
    const found = resolve(catalog, ref);
    if (!found) throw new Error("Seed approval references an unknown component");
    return {
      serial: index + 1,
      target: address(found.sheet, found.part),
      fingerprint: found.part.fingerprint,
      decision: "accepted" as const,
      note: "Approved in the opening coordination round."
    };
  });
  const workspace = { catalog, active: seed.active, reviews, resolutions: [], packages: [], generation: reviews.length };
  activeDrawings(workspace);
  return workspace;
}

function readWorkspace(file: string): Workspace | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Workspace;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

type Body = Record<string, unknown>;
export type Command = "import" | "select" | "review" | "resolve" | "issue";

function note(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 1000) {
    throw new Error("Provide a review note up to 1000 characters");
  }
  return value.trim();
}

export class Store {
  private state: Workspace;
  private file: string;

  constructor(file: string, seed: Seed) {
    this.file = file;
    this.state = readWorkspace(file) ?? seedWorkspace(seed);
  }

  snapshot(): Workspace { return structuredClone(this.state); }

  private save(next: Workspace): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const temp = `${this.file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify(next, null, 2), { encoding: "utf8", flag: "wx" });
      renameSync(temp, this.file);
    } finally {
      rmSync(temp, { force: true });
    }
    this.state = next;
  }

  apply(command: Command, body: Body) {
    if (body.generation !== this.state.generation) throw new StaleGeneration();
    const state = this.snapshot();
    const serial = state.generation + 1;
    let issued: IssuedPackage | undefined;

    switch (command) {
      case "import": {
        const next = compile(body.drawing as EditionInput);
        if (drawing(state.catalog, next.sheet, next.edition)) throw new Error("Edition already exists");
        state.catalog.push(next);
        break;
      }
      case "select": {
        const sheet = id(body.sheet);
        const edition = id(body.edition);
        if (!drawing(state.catalog, sheet, edition)) throw new Error("Unknown drawing edition");
        state.active[sheet] = edition;
        break;
      }
      case "review": {
        const ref = target(body.target);
        const found = resolve(state.catalog, ref);
        if (!found || state.active[ref.sheet] !== ref.edition || found.part.fingerprint !== body.fingerprint) {
          throw new Error("Review target does not match the selected drawing");
        }
        const decision = body.decision;
        if (decision !== "accepted" && decision !== "revise") throw new Error("Invalid review decision");
        state.reviews.push({ serial, target: ref, fingerprint: found.part.fingerprint, note: note(body.note), decision });
        break;
      }
      case "resolve": {
        const clash = clashes(activeDrawings(state)).find(item => item.id === body.clash);
        if (!clash) throw new Error("Clash is outside the selected drawing set");
        state.resolutions.push({ serial, clash: clash.id, note: note(body.note) });
        break;
      }
      case "issue": {
        issued = issue(state, state.generation, new Date().toISOString());
        state.packages.push(issued);
        break;
      }
    }
    state.generation = serial;
    this.save(state);
    return { generation: serial, issued: issued?.id };
  }
}
