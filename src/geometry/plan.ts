export type Point = readonly [number, number];
export type Matrix = readonly [number, number, number, number, number, number];
export const identity: Matrix = [1, 0, 0, 1, 0, 0];
export const EPSILON = 1e-8;

export function transform([a, b, c, d, e, f]: Matrix, [x, y]: Point): Point {
  return [a * x + c * y + e, b * x + d * y + f];
}

export function inverse([a, b, c, d, e, f]: Matrix): Matrix {
  const determinant = a * d - b * c;
  if (Math.abs(determinant) < EPSILON) throw new Error("Singular drawing transform");
  return [
    d / determinant, -b / determinant, -c / determinant, a / determinant,
    (c * f - d * e) / determinant, (b * e - a * f) / determinant
  ];
}

export interface Control {
  name: string;
  local: Point;
  site: Point;
}

export function register(controls: Control[]): Matrix {
  const [first, second] = controls;
  if (!first || !second || new Set(controls.map(control => control.name)).size !== controls.length) {
    throw new Error("Distinct survey controls required");
  }
  const [x, y] = first.local;
  const [u, v] = first.site;
  const dx = second.local[0] - x;
  const dy = second.local[1] - y;
  const du = second.site[0] - u;
  const dv = second.site[1] - v;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared < EPSILON) throw new Error("Coincident survey controls");
  const a = (du * dx + dv * dy) / lengthSquared;
  const b = (dv * dx - du * dy) / lengthSquared;
  const matrix: Matrix = [a, b, -b, a, u - a * x + b * y, v - b * x - a * y];
  inverse(matrix);
  for (const { name, local, site } of controls) {
    const [px, py] = transform(matrix, local);
    if (Math.hypot(px - site[0], py - site[1]) > 0.001) {
      throw new Error(`Survey control ${name} is inconsistent`);
    }
  }
  return matrix;
}

const cross = (a: Point, b: Point, c: Point) =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

function edges(ring: readonly Point[]) {
  return ring.map((p, index) => [p, ring[(index + 1) % ring.length]] as const);
}

export function assertConvex(ring: readonly Point[]): void {
  if (ring.length < 3 || ring.length > 128) throw new Error("Expected a convex outline");
  const sign = Math.sign(cross(ring[0], ring[1], ring[2]));
  for (const [a, b] of edges(ring)) {
    if (!sign || ring.some(p => p !== a && p !== b && sign * cross(a, b, p) <= EPSILON)) {
      throw new Error("Expected a strictly convex outline");
    }
  }
}

export function contains(ring: readonly Point[], point: Point): boolean {
  const sides = edges(ring).map(([a, b]) => cross(a, b, point));
  return sides.every(side => side >= -EPSILON) || sides.every(side => side <= EPSILON);
}

export function overlaps(a: readonly Point[], b: readonly Point[]): boolean {
  for (const [p, q] of [...edges(a), ...edges(b)]) {
    const nx = q[1] - p[1];
    const ny = p[0] - q[0];
    const left = a.map(([x, y]) => x * nx + y * ny);
    const right = b.map(([x, y]) => x * nx + y * ny);
    if (Math.min(Math.max(...left), Math.max(...right)) -
        Math.max(Math.min(...left), Math.min(...right)) <= EPSILON * Math.hypot(nx, ny)) return false;
  }
  return true;
}

export function canonicalRing(ring: readonly Point[]): string {
  const vertices = ring.map(([x, y]) => `${Math.round(x * 1000)},${Math.round(y * 1000)}`);
  const orders = [vertices, [...vertices].reverse()];
  return orders.flatMap(order => order.map((_, i) => [...order.slice(i), ...order.slice(0, i)].join(";")))
    .sort()[0];
}
