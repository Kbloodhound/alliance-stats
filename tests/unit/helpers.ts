/** 시험 공용 도구. 모든 자료는 합성(가짜)이다. */
import { buildDataset, type Dataset, type Link, type Snapshot } from '../../src/core/analysis';
import { ALL_COLUMNS, WIDTH } from '../../src/core/schema';
import { HOUR } from '../../src/core/time';

export const MONDAY = Date.UTC(2026, 2, 2);
export const H = (h: number) => MONDAY + h * HOUR;
export const every = (hours: number, count: number) => Array.from({ length: count }, (_, i) => H(hours * i));
export const range = (from: number, to: number, step = 1) => Array.from({ length: Math.ceil((to - from) / step) }, (_, i) => from + i * step);

export const HEADER = ALL_COLUMNS.slice();
/** ALL_COLUMNS 순서의 한 줄: 회원, 소속 주, 문벌, 랭킹 2, 이번 주 4, 총량 4, 세력치, 평점 6 */
export const line = (name: string, { contrib = 1000, week = 10, guild = '선발대', power = 30000 }: { contrib?: number | string; week?: number; guild?: string; power?: number } = {}): (string | number)[] =>
  [name, '가온주', guild, 1, 2, week, week, 0, 0, contrib, 100, 50, 60, power, 10, 0, 5, 1, 6, 9];
export const text = (rows: (string | number)[][], header: string[] = HEADER) => `${[header, ...rows].map((r) => r.join(', ')).join('\n')}\n`;
export const bytes = (s: string) => new TextEncoder().encode(s);

export type People = Record<string, (number | null)[]>;
/** people = { 이름: [총량, ...] } (없던 때는 null). 네 총량에 모두 같은 수를 넣는다. */
export function snaps(times: number[], people: People, power: (name: string, i: number) => number = () => 30000): Snapshot[] {
  return times.map((t, i) => {
    const names = Object.keys(people).filter((n) => people[n][i] !== null && people[n][i] !== undefined);
    const values = new Float64Array(names.length * WIDTH);
    names.forEach((n, r) => { values.fill(people[n][i]!, r * WIDTH + 4, r * WIDTH + 8); values[r * WIDTH + 8] = power(n, i); });
    return { t, sheet: { names, guilds: names.map(() => '선발대'), states: names.map(() => '가온주'), values } };
  });
}
export const table = (times: number[], people: People, links: Link[] = []): Dataset => buildDataset(snaps(times, people), links)!;

export function random(seed: number) {
  let s = seed;
  const next = () => { s = (s * 1103515245 + 12345) % 2147483648; return (s + 0.5) / 2147483648; };
  return { next, noise: (sigma: number) => Math.exp(sigma * Math.sqrt(-2 * Math.log(next())) * Math.cos(2 * Math.PI * next())) };
}
/** rates = 구간별 동맹 공통 시간당 수급량. extra = { 이름: 구간별 시간당 수급량 } */
export function crowd(rates: number[], { count = 20, hours = 2, extra = {} as Record<string, number[]> } = {}): Dataset {
  const rng = random(1), people: People = {};
  const add = (name: string, gains: number[]) => { let x = 1e6; people[name] = [x, ...gains.map((g) => Math.round(x += g * hours))]; };
  for (let i = 0; i < count; i++) add(`보통${String(i).padStart(2, '0')}`, rates.map((r) => r * rng.noise(0.15)));
  for (const [name, gains] of Object.entries(extra)) add(name, gains);
  return table(every(hours, rates.length + 1), people);
}
