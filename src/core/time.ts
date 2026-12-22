/** 시각은 모두 '한국 시간의 벽시계 값'을 UTC인 것처럼 담은 밀리초로 다룬다. 보는 기기의 시간대에 영향받지 않는다. */
export const MIN = 60_000;
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const WEEKDAYS = '월화수목금토일';

const p2 = (n: number) => String(n).padStart(2, '0');

export const nowKst = () => Date.now() + 9 * HOUR;
/** 월요일 = 0 */
export const weekday = (t: number) => (new Date(t).getUTCDay() + 6) % 7;
export const dayStart = (t: number) => Math.floor(t / DAY) * DAY;
export const monthStart = (t: number, add = 0) => {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + add, 1);
};

/** 없는 날짜(13월, 25시)면 null */
export function makeTime(y: number, mo: number, d: number, h = 0, mi = 0, s = 0): number | null {
  const t = Date.UTC(y, mo - 1, d, h, mi, s);
  const x = new Date(t);
  const same = x.getUTCFullYear() === y && x.getUTCMonth() === mo - 1 && x.getUTCDate() === d
    && x.getUTCHours() === h && x.getUTCMinutes() === mi && x.getUTCSeconds() === s;
  return same ? t : null;
}

/** 저장용 14자리 글자: 20260131180055 */
export function stamp(t: number): string {
  const d = new Date(t);
  return `${String(d.getUTCFullYear()).padStart(4, '0')}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}${p2(d.getUTCSeconds())}`;
}
export function unstamp(s: string): number | null {
  const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(s);
  return m ? makeTime(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]) : null;
}

/** <input type="date">, <input type="time">와 주고받는 글자 */
export const isoDate = (t: number) => new Date(t).toISOString().slice(0, 10);
export const isoTime = (t: number, seconds = false) => new Date(t).toISOString().slice(11, seconds ? 19 : 16);
export function fromIso(date: string, time: string): number | null {
  const t = Date.parse(`${date}T${time.length === 5 ? time + ':00' : time}Z`);
  return Number.isFinite(t) ? t : null;
}

export const fmtTime = (t: number) => isoTime(t);
/** 12월 7일(월) */
export function fmtDay(t: number, now = nowKst()): string {
  const d = new Date(t);
  const year = d.getUTCFullYear() === new Date(now).getUTCFullYear() ? '' : `${d.getUTCFullYear()}년 `;
  return `${year}${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일(${WEEKDAYS[weekday(t)]})`;
}
export const fmt = (t: number) => `${fmtDay(t)} ${fmtTime(t)}`;
/** 12/7 */
export const shortDay = (t: number) => `${new Date(t).getUTCMonth() + 1}/${new Date(t).getUTCDate()}`;

/** 1.5 -> "1시간 30분", 72 -> "3일" */
export function fmtSpan(hours: number): string {
  if (hours >= 48) return `${+(hours / 24).toFixed(1)}일`;
  const total = Math.round(hours * 60);
  const h = Math.floor(total / 60), m = total % 60;
  return h && m ? `${h}시간 ${m}분` : h ? `${h}시간` : `${m}분`;
}

/** 기간 이름: 하루짜리는 "12/7(월)", 같은 날이면 "12/7 19:00~20:10" */
export function spanLabel(a: number, b: number): string {
  if (a === dayStart(a) && b === dayStart(b)) {
    const last = b - DAY;
    return last <= a ? `${shortDay(a)}(${WEEKDAYS[weekday(a)]})` : `${shortDay(a)}~${shortDay(last)}`;
  }
  return dayStart(a) === dayStart(b) ? `${shortDay(a)} ${fmtTime(a)}~${fmtTime(b)}` : `${shortDay(a)} ${fmtTime(a)}~${shortDay(b)} ${fmtTime(b)}`;
}
