import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { address, compile, digest, drawing, id, identity, resolve, selection, target } from "../drawings/catalog.ts";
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
  if (new Set(catalog.map(identity)).size !== catalog.length) {
    throw new Error("Duplicate edition in initial catalog");
  }
  const reviews = seed.accepted.map((ref, index) => {
    const found = resolve(catalog, target(ref));
    if (!found) throw new Error("Seed approval references an unknown component");
    return {
      serial: index + 1,
      target: address(found.sheet, found.part),
      fingerprint: found.part.fingerprint,
      decision: "accepted" as const,
      note: "Approved in the opening coordination round."
    };
  });
  const active: Record<string, string> = {};
  for (const [sheet, edition] of Object.entries(seed.active)) {
    const found = drawing(catalog, sheet, edition);
    if (!found) throw new Error(`Unknown active drawing ${sheet}/${edition}`);
    if (Object.keys(active).some(existing => existing.split("/")[0] === found.sheet)) {
      throw new Error(`Sheet ${found.sheet} cannot publish two design options`);
    }
    active[selection(found)] = edition;
  }
  const workspace = { catalog, active, reviews, resolutions: [], packages: [], generation: reviews.length };
  activeDrawings(workspace);
  return workspace;
}

function legacyTarget(value: unknown): Target {
  const legacy = value as Partial<Target> | undefined;
  return { ...target(legacy), option: "A" };
}

function legacyClash(ends: Target[]): string {
  return digest(ends.map(end => `${end.sheet}/${end.edition}/${end.component}`).sort());
}

function upgradeWorkspace(state: Workspace): Workspace {
  if (state.catalog.every(item => typeof item.option === "string")) return state;
  const legacy = state.catalog.map(item => ({ ...item, option: "A" }));
  const active = Object.fromEntries(Object.entries(state.active).map(([sheet, edition]) => [`${sheet}/A`, edition]));
  const migrated = {
    ...state,
    catalog: legacy,
    active,
    reviews: state.reviews.map(review => ({ ...review, target: legacyTarget(review.target) })),
    packages: state.packages.map(pkg => ({
      ...pkg,
      sheets: pkg.sheets.map(label => {
        const [sheet, edition] = label.split("/");
        return `${sheet}/A/${edition}`;
      }),
      drawings: pkg.drawings.map(item => ({ ...item, option: "A" })),
      components: pkg.components.map(component => ({
        ...component,
        target: legacyTarget(component.target),
        references: component.references.map(legacyTarget),
        review: component.review && { ...component.review, target: legacyTarget(component.review.target) }
      }))
    }))
  };
  const remapped = clashes(activeDrawings(migrated)).map(clash =>
    [legacyClash(clash.ends), clash.id] as const);
  return {
    ...migrated,
    resolutions: state.resolutions.map(resolution => {
      const renamed = remapped.find(([before]) => before === resolution.clash)?.[1];
      return renamed ? { ...resolution, clash: renamed } : resolution;
    })
  };
}

function readWorkspace(file: string): Workspace | undefined {
  try {
    return upgradeWorkspace(JSON.parse(readFileSync(file, "utf8")) as Workspace);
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
        if (drawing(state.catalog, next.sheet, next.edition, next.option)) throw new Error("Edition already exists");
        state.catalog.push(next);
        break;
      }
      case "select": {
        const sheet = id(body.sheet);
        const option = id(body.option ?? "A");
        const edition = id(body.edition);
        if (!drawing(state.catalog, sheet, edition, option)) throw new Error("Unknown drawing edition");
        for (const existing of Object.keys(state.active)) {
          if (existing.split("/")[0] === sheet) delete state.active[existing];
        }
        state.active[selection({ sheet, option })] = edition;
        break;
      }
      case "review": {
        const ref = target(body.target);
        const found = resolve(state.catalog, ref);
        if (!found || state.active[selection(ref)] !== ref.edition || found.part.fingerprint !== body.fingerprint) {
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
