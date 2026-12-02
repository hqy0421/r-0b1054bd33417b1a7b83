import { digest, key } from "../drawings/catalog.ts";
import { closure } from "../review/assessment.ts";
import type { ReviewState } from "../review/assessment.ts";

export function prepare(state: ReviewState, generation: number) {
  const result = closure(state);
  return { generation, ...result, canIssue: result.selected.length > 0 && result.blockers.length === 0 };
}

export function issue(state: ReviewState, generation: number, issuedAt: string) {
  const candidate = prepare(state, generation);
  if (!candidate.canIssue) throw new Error("Review closure has blockers");
  const evidence = {
    format: "sheetverdict/release-1",
    generation,
    issuedAt,
    drawings: candidate.selected,
    components: candidate.rows.map(row => ({
      target: row.target,
      siteOutline: row.part.siteOutline,
      fingerprint: row.part.fingerprint,
      references: row.part.refs,
      review: row.review
    })),
    clashes: candidate.clashes
  };
  return { id: digest(evidence), ...structuredClone(evidence) };
}

export type IssuedPackage = ReturnType<typeof issue>;

export function manifest(packages: IssuedPackage[]) {
  return packages.map(({ id, issuedAt, generation, drawings }) => ({
    id, issuedAt, generation, sheets: drawings.map(drawing => `${drawing.sheet}/${drawing.edition}`)
  }));
}

export function evidenceIndex(record: IssuedPackage) {
  return record.components.map(component => ({
    at: key(component.target),
    basis: component.review ? key(component.review.target) : null,
    references: component.references.map(key)
  }));
}
