/** 파일명과 CSV 내용을 읽는다. 문제가 하나라도 있으면 파일 전체를 거부한다. */
import { ALL_COLUMNS, GUILD, INT_COLUMNS, NAME, NO_GUILD, NUMBERS, REQUIRED, STATE, TEXTS, WIDTH } from './schema';
import { makeTime } from './time';

export const MAX_BYTES = 1024 * 1024; // 200명짜리 파일은 약 25KB
export const MAX_ROWS = 1000;
const MAX_ERRORS = 20;
const MAX_NUMBER = 1e15;

/** 파일 하나에서 분석에 쓰는 부분. 원본은 따로 그대로 보관한다. */
export interface Sheet {
  names: string[];
  guilds: string[];
  states: string[];
  /** 회원 수 x NUMBERS 순서의 숫자 */
  values: Float64Array;
}
export interface Parsed { sheet: Sheet; hash: string; warnings: string[] }

/** 사용자에게 그대로 보여줄 수 있는 오류 목록 */
export class ParseError extends Error {
  constructor(public errors: string[]) { super(errors.join('\n')); }
}

const TIME_RE = /(?<![0-9])([0-9]{4})\s*[年년]\s*([0-9]{1,2})\s*[月월]\s*([0-9]{1,2})\s*[日일]\s*([0-9]{1,2})\s*[时時시]\s*([0-9]{1,2})\s*[分분]\s*([0-9]{1,2})\s*[秒초]/g;

/** 파일명에서 생성 시각을 읽는다. 확실하지 않으면 null (추측하지 않는다). */
export function parseFilenameTime(filename: string): number | null {
  const found = new Map<string, string[]>();
  for (const m of filename.normalize('NFKC').matchAll(TIME_RE)) found.set(m.slice(1).join(','), m.slice(1));
  if (found.size !== 1) return null;
  const [y, mo, d, h, mi, s] = [...found.values()][0].map(Number);
  return makeTime(y, mo, d, h, mi, s);
}

function decode(raw: Uint8Array): string {
  for (const encoding of ['utf-8', 'euc-kr']) { // euc-kr 이름의 디코더가 엑셀 한글(CP949)까지 읽는다
    try { return new TextDecoder(encoding, { fatal: true }).decode(raw); } catch { /* 다음 인코딩 */ }
  }
  throw new ParseError(['글자를 읽을 수 없어요. 게임에서 받은 CSV 파일이 맞는지 확인해 주세요.']);
}

/** 한 줄을 칸으로 나눈다. 따옴표 짝이 맞지 않으면 null. */
function splitQuoted(line: string): string[] | null {
  const cells: string[] = [];
  let i = 0;
  for (;;) {
    while (line[i] === ' ') i++;
    let cell = '';
    if (line[i] === '"') {
      for (i++; ; i++) {
        if (i >= line.length) return null;
        if (line[i] !== '"') cell += line[i];
        else if (line[i + 1] === '"') { cell += '"'; i++; }
        else { i++; break; }
      }
      if (i < line.length && line[i] !== ',') return null;
    } else {
      const next = line.indexOf(',', i);
      cell = line.slice(i, next < 0 ? undefined : next);
      i = next < 0 ? line.length : next;
    }
    cells.push(cell.trim());
    if (i >= line.length) return cells;
    i++;
  }
}

function readRows(text: string): { line: number; cells: string[] }[] {
  const lines = text.split(/\r\n|\n|\r/);
  let rows: (string[] | null)[] = lines.map(splitQuoted);
  // 닉네임에 짝이 맞지 않는 따옴표가 있으면 파일 전체에서 따옴표를 보통 글자로 읽는다.
  if (rows.some((r) => !r)) rows = lines.map((l) => l.split(',').map((c) => c.trim()));
  return rows.map((cells, i) => ({ line: i + 1, cells: cells! })).filter((r) => r.cells.some(Boolean));
}

const headerKey = (s: string) => s.normalize('NFKC').replace(/\s+/g, '');
const CANONICAL = new Map(ALL_COLUMNS.map((c) => [headerKey(c), c]));

function toNumber(text: string, integer: boolean): number | null {
  if (/^[0-9]{1,3}(,[0-9]{3})+(\.[0-9]+)?$/.test(text)) text = text.replaceAll(',', '');
  if (!(integer ? /^[0-9]+(\.0+)?$/ : /^[0-9]+(\.[0-9]+)?$/).test(text)) return null;
  const value = Number(text);
  return value > MAX_NUMBER ? null : value;
}

export const compareText = (a: string, b: string): number => {
  // 글자 번호(코드 포인트) 순서. 기본 비교(<)는 일부 특수 글자에서 순서가 달라진다.
  if (a === b) return 0;
  const x = [...a], y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] !== y[i]) return x[i].codePointAt(0)! - y[i].codePointAt(0)!;
  }
  return x.length - y.length;
};
const compareCells = (a: string[], b: string[]) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const c = compareText(a[i], b[i]);
    if (c) return c;
  }
  return a.length - b.length;
};

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 검사 없이 빠르게 읽는 부분과 검사가 같은 코드를 쓴다. 해시가 필요 없으면 readSheet만 쓴다. */
export function readSheet(raw: Uint8Array): { sheet: Sheet; warnings: string[]; canonical: () => string } {
  if (raw.length > MAX_BYTES) throw new ParseError([`파일이 너무 커요(${(raw.length / 1e6).toFixed(1)}MB). 최대 1MB까지 올릴 수 있어요.`]);
  const text = decode(raw);
  if (text.includes('\0')) throw new ParseError(['CSV가 아니거나 손상된 파일이에요. 게임에서 다시 받아 주세요.']);
  const rows = readRows(text);
  if (!rows.length) throw new ParseError(['빈 파일이에요. 게임에서 다시 받아 주세요.']);

  const header = rows[0].cells.map((c) => CANONICAL.get(headerKey(c)) ?? c);
  const errors = [...new Set(header)].filter((c) => c && header.filter((x) => x === c).length > 1)
    .map((c) => `1행(제목): '${c}' 열이 두 번 이상 있어요.`);
  const missing = REQUIRED.filter((c) => !header.includes(c));
  if (missing.length) errors.push(`1행(제목): 꼭 필요한 열이 없어요: ${missing.join(', ')}`);
  if (errors.length) throw new ParseError(errors);
  const body = rows.slice(1);
  if (!body.length) throw new ParseError(['제목 줄만 있고 회원 자료가 없어요.']);
  if (body.length > MAX_ROWS) throw new ParseError([`회원 수가 너무 많아요(${body.length}명). 최대 ${MAX_ROWS}명이에요.`]);

  const index = new Map(header.map((c, i) => [c, i]));
  const sheet: Sheet = { names: [], guilds: [], states: [], values: new Float64Array(body.length * WIDTH) };
  const firstLine = new Map<string, number>();
  body.forEach(({ line, cells }, r) => {
    if (cells.length !== header.length) {
      errors.push(`${line}행: 칸 수가 ${cells.length}개예요(제목은 ${header.length}개).`);
      return;
    }
    for (const column of ALL_COLUMNS) {
      const at = index.get(column);
      if (at === undefined || TEXTS.includes(column)) continue;
      const n = toNumber(cells[at], INT_COLUMNS.includes(column));
      if (n === null) {
        const shown = cells[at] ? `'${cells[at].slice(0, 30)}'` : '빈칸';
        errors.push(`${line}행 '${column}' 열: 숫자가 아니거나 범위를 벗어났어요(${shown}).`);
      } else if (NUMBERS.includes(column)) sheet.values[r * WIDTH + NUMBERS.indexOf(column)] = n;
    }
    const cell = (c: string) => (index.has(c) ? cells[index.get(c)!].normalize('NFC') : '');
    const name = cell(NAME);
    if (!name) errors.push(`${line}행 '${NAME}' 열: 닉네임이 비어 있어요.`);
    else if (firstLine.has(name)) errors.push(`${line}행 '${NAME}' 열: 닉네임 '${name}'이(가) ${firstLine.get(name)}행과 겹쳐요.`);
    else firstLine.set(name, line);
    sheet.names.push(name);
    sheet.guilds.push(cell(GUILD) || NO_GUILD);
    sheet.states.push(cell(STATE));
  });
  if (errors.length) {
    throw new ParseError(errors.length > MAX_ERRORS ? [...errors.slice(0, MAX_ERRORS), `… 외 ${errors.length - MAX_ERRORS}건`] : errors);
  }
  const warnings: string[] = [];
  const absent = ALL_COLUMNS.filter((c) => !index.has(c));
  if (absent.length) warnings.push(`없는 열이 있어요: ${absent.join(', ')}. 분석에는 지장이 없어요.`);
  const extra = header.filter((c) => !ALL_COLUMNS.includes(c));
  if (extra.length) warnings.push(`처음 보는 열이 있어요: ${extra.join(', ')}. 원본 파일 안에 그대로 보관해요.`);
  // 글자 방식·줄바꿈·행 순서가 달라도 내용이 같으면 같은 값이 나온다.
  const canonical = () => `[${[header, ...body.map((r) => r.cells).sort(compareCells)]
    .map((row) => `[${row.map((c) => JSON.stringify(c)).join(', ')}]`).join(', ')}]`;
  return { sheet, warnings, canonical };
}

export async function parseCsv(raw: Uint8Array): Promise<Parsed> {
  const { sheet, warnings, canonical } = readSheet(raw);
  return { sheet, warnings, hash: await sha256(canonical()) };
}
