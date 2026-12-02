import { createHash } from "node:crypto";
import { assertConvex, canonicalRing, contains, register, transform } from "../geometry/plan.ts";
import type { Control, Matrix, Point } from "../geometry/plan.ts";

export const DEFAULT_OPTION = "A";

export interface Target { sheet: string; option: string; edition: string; component: string }
export interface Layer { id: string; label: string; color: string }
export interface Part {
  id: string;
  label: string;
  layer: string;
  outline: Point[];
  occupancy: boolean;
  refs: Target[];
}
export interface EditionInput {
  sheet: string;
  option?: string;
  edition: string;
  title: string;
  discipline: string;
  controls: Control[];
  layers: Layer[];
  parts: Part[];
}
export interface Component extends Part {
  siteOutline: Point[];
  fingerprint: string;
}
export interface Drawing extends Omit<EditionInput, "parts" | "option"> {
  option: string;
  matrix: Matrix;
  parts: Component[];
}
export interface DesignIdentity { sheet: string; option: string; edition: string }

const identifier = /^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/;

export function id(value: unknown): string {
  if (typeof value !== "string" || !identifier.test(value)) throw new Error("Invalid identifier");
  return value;
}

export function target(value: unknown, fallbackOption = DEFAULT_OPTION): Target {
  if (!value || typeof value !== "object") throw new Error("Component address required");
  const input = value as Partial<Target>;
  return {
    sheet: id(input.sheet),
    option: id(input.option ?? fallbackOption),
    edition: id(input.edition),
    component: id(input.component)
  };
}

export function key({ sheet, option, edition, component }: Target): string {
  return `${sheet}/${option}/${edition}/${component}`;
}

export function identity({ sheet, option, edition }: DesignIdentity): string {
  return `${sheet}/${option}/${edition}`;
}

export function selection({ sheet, option }: { sheet: string; option: string }): string {
  return `${sheet}/${option}`;
}

export const address = (drawing: Drawing, { id }: Component): Target => ({
  sheet: drawing.sheet, option: drawing.option, edition: drawing.edition, component: id
});

export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function point(value: unknown): asserts value is Point {
  if (!Array.isArray(value) || value.length !== 2 ||
      value.some(n => typeof n !== "number" || !Number.isFinite(n) || Math.abs(n) > 1e6)) {
    throw new Error("Invalid plan point");
  }
}

export function compile(input: EditionInput): Drawing {
  id(input.sheet);
  const option = id(input.option ?? DEFAULT_OPTION);
  id(input.edition);
  id(input.discipline);
  if (typeof input.title !== "string" || !input.title.trim()) throw new Error("Drawing title required");
  for (const control of input.controls) {
    id(control.name);
    point(control.local);
    point(control.site);
  }
  const matrix = register(input.controls);
  const layerIds = new Set<string>();
  for (const layer of input.layers) {
    if (layerIds.has(id(layer.id)) || typeof layer.label !== "string" || !/^#[a-f\d]{6}$/i.test(layer.color)) {
      throw new Error("Invalid or duplicate layer");
    }
    layerIds.add(layer.id);
  }
  const partIds = new Set<string>();
  const parts = input.parts.map(part => {
    if (partIds.has(id(part.id)) || !layerIds.has(part.layer) || typeof part.label !== "string" ||
        typeof part.occupancy !== "boolean" || !Array.isArray(part.refs)) throw new Error("Invalid component");
    partIds.add(part.id);
    part.outline.forEach(point);
    assertConvex(part.outline);
    const refs = part.refs.map(ref => target(ref, option));
    const siteOutline = part.outline.map(p => {
      const mapped = transform(matrix, p);
      point(mapped);
      return mapped;
    });
    assertConvex(siteOutline);
    const fingerprint = digest([input.discipline, part.layer, canonicalRing(siteOutline)]);
    return { ...part, refs, siteOutline, fingerprint };
  });
  return { ...input, option, matrix, parts };
}

export function drawing(catalog: Drawing[], sheet: string, edition: string, option = DEFAULT_OPTION): Drawing | undefined {
  return catalog.find(item => item.sheet === sheet && item.option === option && item.edition === edition);
}

export function resolve(catalog: Drawing[], ref: Target) {
  const sheet = drawing(catalog, ref.sheet, ref.edition, ref.option);
  const part = sheet?.parts.find(candidate => candidate.id === ref.component);
  return sheet && part ? { sheet, part } : undefined;
}

export function previous(catalog: Drawing[], current: Drawing): Drawing | undefined {
  const index = catalog.indexOf(current);
  if (index <= 0) return undefined;
  return catalog.slice(0, index).findLast(item =>
    item.sheet === current.sheet && item.option === current.option);
}

export function hit(drawing: Drawing, sitePoint: Point, visible: ReadonlySet<string>) {
  return [...drawing.layers].reverse().filter(layer => visible.has(layer.id)).flatMap(layer =>
    [...drawing.parts].reverse().filter(part => part.layer === layer.id && contains(part.siteOutline, sitePoint))
  );
}
