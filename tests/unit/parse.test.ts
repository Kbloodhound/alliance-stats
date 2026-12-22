import { gzipSync } from 'fflate';
import { describe, expect, test } from 'vitest';
import { safeCell, toCsv } from '../../src/core/export';
import { MAX_ROWS, parseCsv, ParseError, parseFilenameTime } from '../../src/core/parse';
import { totalCol, WIDTH } from '../../src/core/schema';
import { fmt, fmtSpan, fromIso, makeTime, spanLabel, stamp, unstamp, weekday } from '../../src/core/time';
import { unpack } from '../../src/data/store';
import { bytes, H, HEADER, line, text } from './helpers';

const WHEN = Date.UTC(2026, 2, 7, 18, 0, 55), NAME = '동맹 통계2026年03月07日18时00分55秒';

describe('파일 이름의 시각', () => {
  test.each([`${NAME}.csv`, `${NAME} (1).csv`, `${NAME}(12).CSV`, `${NAME}.csv`.normalize('NFD'), '동맹 통계2026년03월07일18시00분55초.csv',
    '2026年3月7日 18時0分55秒.csv', '동맹통계_2026년03月07日18时00分55秒.csv', '동맹 통계2026年03月07日18时00分55秒.csv'])('%s', (name) => {
    expect(parseFilenameTime(name)).toBe(WHEN);
  });
  test.each(['동맹 통계.csv', '동맹 통계20260307180055.csv', '동맹 통계2026年13月07日18时00分55秒.csv', '동맹 통계2026年02月30日18时00分55秒.csv',
    '동맹 통계2026年03月07日25时00分55秒.csv', '동맹 통계2026年03月07日18时00分.csv', `${NAME}${NAME.replace('55秒', '56秒')}.csv`])('추측하지 않음: %s', (name) => {
    expect(parseFilenameTime(name)).toBeNull();
  });
});

const parse = (rows: (string | number)[][], header?: string[]) => parseCsv(bytes(text(rows, header)));
async function errorsOf(raw: Uint8Array | string): Promise<string> {
  try { await parseCsv(typeof raw === 'string' ? bytes(raw) : raw); } catch (e) {
    expect(e).toBeInstanceOf(ParseError);
    return (e as ParseError).errors.join('\n');
  }
  throw new Error('오류가 나야 한다');
}

describe('CSV 읽기', () => {
  test('모든 열과 특수한 이름', async () => {
    const { sheet, warnings } = await parseCsv(bytes(`\ufeff${text([line('丶가상ㆍ하나'), line('๓가상丷둘', { guild: '' })])}\n\n`));
    expect(sheet.names).toEqual(['丶가상ㆍ하나', '๓가상丷둘']);
    expect(sheet.guilds).toEqual(['선발대', '없음']);
    expect(sheet.values[totalCol('공헌')]).toBe(1000);
    expect(sheet.values[WIDTH + 8]).toBe(30000);
    expect(warnings).toEqual([]);
  });
  test('줄바꿈과 행 순서가 달라도 같은 내용으로 본다', async () => {
    const a = await parse([line('가나다'), line('라마바', { contrib: 5 })]);
    const b = await parseCsv(bytes(text([line('라마바', { contrib: 5 }), line('가나다')]).replaceAll('\n', '\r\n')));
    const c = await parse([line('가나다'), line('라마바', { contrib: 6 })]);
    expect(b.hash).toBe(a.hash);
    expect(c.hash).not.toBe(a.hash);
  });
  test('엑셀 한글(CP949)로 저장된 파일', async () => {
    // '가' = B0 A1, '나' = B3 AA. Node의 디코더는 CP949에만 있는 글자(힣 등)를 몰라 그것은 브라우저 시험에서 본다.
    const [before, after] = text([line('@@')]).split('@@');
    const back = new Map<string, number[]>();
    const decoder = new TextDecoder('euc-kr');
    for (let a = 0x81; a <= 0xfe; a++) for (let b = 0x41; b <= 0xfe; b++) { const ch = decoder.decode(new Uint8Array([a, b])); if (ch.length === 1 && !back.has(ch)) back.set(ch, [a, b]); }
    const encode = (s: string) => [...s].flatMap((ch) => (ch.charCodeAt(0) < 128 ? [ch.charCodeAt(0)] : back.get(ch)!));
    const { sheet, hash } = await parseCsv(new Uint8Array([...encode(before), 0xb0, 0xa1, 0xb3, 0xaa, ...encode(after)]));
    expect(sheet.names).toEqual(['가나']);
    expect(sheet.guilds).toEqual(['선발대']);
    expect(hash).toBe((await parse([line('가나')])).hash);
  });
  test('제목의 띄어쓰기는 봐주고, 처음 보는 열과 없는 열은 알려준다', async () => {
    const header = HEADER.map((c) => (c === '공헌이번 주' ? ' 공헌  이번주 ' : c));
    const p = await parse([[...line('가'), 'x']], [...header, '새열']);
    expect(p.sheet.values[0]).toBe(10);
    expect(p.warnings.join()).toContain('새열');
    const q = await parse([line('가').slice(0, -1)], HEADER.slice(0, -1));
    expect(q.warnings.join()).toContain('세력평점');
  });
  test('쉼표가 든 숫자와 따옴표', async () => {
    const p = await parse([line('"쉼,표ㆍ""이름"', { contrib: '"1,234,567"' })]);
    expect(p.sheet.names).toEqual(['쉼,표ㆍ"이름']);
    expect(p.sheet.values[4]).toBe(1234567);
    expect((await parse([line('"가'), line('나"')])).sheet.names).toEqual(['"가', '나"']);
  });
  test('오류는 행과 열을 짚어 준다', async () => {
    const e = await errorsOf(text([line('가'), line('나', { contrib: '12만' }), line('가'), line('라').slice(0, -1), line('')]));
    expect(e).toContain("3행 '공헌총량'");
    expect(e).toContain('12만');
    expect(e).toMatch(/4행 '회원'.*2행과 겹쳐요/);
    expect(e).toContain('5행: 칸 수가 19개');
    expect(e).toMatch(/6행.*비어/);
  });
  test('받을 수 없는 파일들', async () => {
    expect(await errorsOf(text([line('가')], HEADER.map((c) => (c === '전공총량' ? '딴이름' : c))))).toContain('전공총량');
    expect(await errorsOf(text([[...line('가'), 1]], [...HEADER, '전공총량']))).toContain('두 번');
    expect(await errorsOf('')).toContain('빈 파일');
    expect(await errorsOf(text([]))).toContain('회원 자료가 없어요');
    expect(await errorsOf(text(Array.from({ length: MAX_ROWS + 1 }, (_, i) => line(`가${i}`))))).toContain('너무 많아요');
    expect(await errorsOf(new Uint8Array(1024 * 1024 + 1).fill(97))).toContain('너무 커요');
    expect(await errorsOf(new Uint8Array([0xff, 0xff, 0, 1]))).toContain('글자를 읽을 수 없어요');
    expect(await errorsOf(text([line('가', { contrib: -5 })]))).toContain('공헌총량');
    expect(await errorsOf(text([line('가', { contrib: '1e99' })]))).toContain('공헌총량');
    expect((await errorsOf(text(Array.from({ length: 50 }, (_, i) => line(`가${i}`, { contrib: 'x' }))))).split('\n')).toHaveLength(21);
  });
  test('작은 파일로 부풀려 놓은 압축은 풀지 않는다', () => {
    expect(() => unpack(gzipSync(new Uint8Array(5e6)))).toThrow();
    expect(unpack(gzipSync(bytes('가나다')))).toEqual(bytes('가나다'));
  });
});

test('내보내기: 수식을 막고 엑셀에서 한글이 보인다', () => {
  const out = toCsv(['회원', '변화 %'], [['=1+1', -5], ['+가', 1.5], ['-나', NaN], ['@다', null], [' =라', true], ['마,"바', 0]]);
  expect([...bytes(out).slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(out.split('\n').slice(1, 7)).toEqual(["'=1+1,-5", "'+가,1.5", "'-나,", "'@다,", "' =라,true", '"마,""바",0']);
  expect(safeCell('\t=1')).toBe("'\t=1");
});

test('시각 계산', () => {
  expect(makeTime(2026, 2, 29)).toBeNull();
  expect(makeTime(2028, 2, 29)).not.toBeNull();
  expect(unstamp(stamp(WHEN))).toBe(WHEN);
  expect(unstamp('20261301000000')).toBeNull();
  expect(fromIso('2026-03-07', '18:00:55')).toBe(WHEN);
  expect(fromIso('', '18:00')).toBeNull();
  expect(weekday(H(0))).toBe(0);
  expect(fmt(WHEN)).toContain('3월 7일(토) 18:00');
  expect([0.55, 1, 1.5, 24, 72, 84].map(fmtSpan)).toEqual(['33분', '1시간', '1시간 30분', '24시간', '3일', '3.5일']);
  expect([spanLabel(H(0), H(24)), spanLabel(H(0), H(72)), spanLabel(H(19), H(20.5))]).toEqual(['3/2(월)', '3/2~3/4', '3/2 19:00~20:30']);
});
