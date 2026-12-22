/** 어느 때의 자료를 이미 받아 두었는지. [시작, 끝)이고 시각은 1초 단위다. */
export type Span = [number, number];

/** 겹치거나 맞닿은 것을 합쳐 시간순으로 놓는다. */
export function joinSpans(spans: Span[]): Span[] {
  const result: Span[] = [];
  for (const [a, b] of spans.filter(([x, y]) => x < y).sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))) {
    const last = result.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else result.push([a, b]);
  }
  return result;
}

/** [a, b) 가운데 아직 받지 않은 부분 */
export function missingSpans(have: Span[], a: number, b: number): Span[] {
  const result: Span[] = [];
  for (const [x, y] of joinSpans(have)) {
    if (y <= a || x >= b) continue;
    if (x > a) result.push([a, x]);
    a = Math.max(a, y);
  }
  if (a < b) result.push([a, b]);
  return result;
}

/** end 바로 앞까지 빈틈없이 받아 둔 부분의 시작. 하나도 없으면 Infinity */
export const filledFrom = (have: Span[], end: number): number => joinSpans(have).find(([a, b]) => a < end && b >= end)?.[0] ?? Infinity;
