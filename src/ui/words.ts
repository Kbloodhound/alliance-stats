/** 숫자와 판정을 누구나 알아듣는 말로 바꾼다. */
import type { Basis, Row, Verdict } from '../core/analysis';
import { fmtSpan } from '../core/time';

/** 12345 -> 1.2만 */
export function num(x: number): string {
  if (!Number.isFinite(x)) return '-';
  const size = Math.abs(x);
  if (size >= 1e8) return `${+(x / 1e8).toFixed(2)}억`;
  if (size >= 1e4) return `${+(x / 1e4).toFixed(1)}만`;
  return size >= 10 || x === 0 ? Math.round(x).toLocaleString('ko-KR') : String(+x.toFixed(1));
}

/** 지금 / 평소 비율을 말로 */
export function compared(now: number, usual: number, base = '평소'): string {
  if (!Number.isFinite(now) || !Number.isFinite(usual)) return '비교할 자료 없음';
  if (usual <= 0) return now > 0 ? `${base}엔 0이었는데 이번에 벌었음` : `${base}처럼 0`;
  if (now <= 0) return `${base}엔 벌었는데 이번엔 0`;
  const r = now / usual;
  const more = base === '평소' ? '평소보다' : `${base}보다`, of = `${base}의`;
  if (r >= 1.95) return `${more} ${r >= 10 ? Math.round(r).toLocaleString('ko-KR') : +r.toFixed(1)}배 많이`;
  if (r >= 1.1) return `${more} ${Math.round((r - 1) * 100)}% 많이`;
  if (r > 0.9) return `${base}${base === '평소' ? '와' : '과'} 비슷`;
  if (r > 0.55) return `${more} ${Math.round((1 - r) * 100)}% 적게`;
  if (r >= 0.45) return `${of} 절반`;
  return r < 0.01 ? `${of} 1%도 안 됨` : `${of} ${Math.round(r * 100)}%`;
}

const DAYS = ['', '하루째', '이틀째', '사흘째', '나흘째', '닷새째', '엿새째'];
/** 멈춘 시간을 말로: 이틀째 멈춤 */
export function stopped(hours: number): string {
  const days = Math.floor(hours / 24);
  return days < 1 ? `${Math.round(hours)}시간째 멈춤` : `${DAYS[days] ?? `${days}일째`} 멈춤`;
}

export const VERDICT: Record<Verdict, { icon: string; short: string; long: string; tone: 'up' | 'down' | 'mute' | '' }> = {
  surge: { icon: '▲', short: '크게 늘었어요', long: '평소보다도, 다른 사람들보다도 크게 늘었어요.', tone: 'up' },
  drop: { icon: '▼', short: '크게 줄었어요', long: '평소보다도, 다른 사람들보다도 크게 줄었어요.', tone: 'down' },
  allUp: { icon: '△', short: '다 같이 늘었어요', long: '평소보다 늘었지만, 다른 사람들도 함께 늘었어요.', tone: 'mute' },
  allDown: { icon: '▽', short: '다 같이 줄었어요', long: '평소보다 줄었지만, 다른 사람들도 함께 줄었어요.', tone: 'mute' },
  relUp: { icon: '△', short: '남들보다 많았어요', long: '다른 사람들보다 훨씬 많지만, 본인의 평소와 견준 차이는 ‘크게’라고 할 만큼은 아니에요.', tone: 'mute' },
  relDown: { icon: '▽', short: '남들보다 적었어요', long: '다른 사람들보다 훨씬 적지만, 본인의 평소와 견준 차이는 ‘크게’라고 할 만큼은 아니에요.', tone: 'mute' },
  normal: { icon: '·', short: '평소 수준', long: '평소 오르내리던 범위 안이에요.', tone: '' },
  lack: { icon: '?', short: '아직 몰라요', long: '판단하기에는 자료가 모자라요.', tone: 'mute' },
  partial: { icon: '…', short: '아직 진행 중', long: '기간이 다 지나지 않아 판단하지 않았어요.', tone: 'mute' },
};

/** 이미 끝난 시즌에는 '진행 중'이 없다. */
const ENDED: typeof VERDICT = { ...VERDICT, partial: { icon: '…', short: '일부만 있음', long: '이 기간의 일부만 자료가 있어 판단하지 않았어요.', tone: 'mute' } };
export const verdictWords = (archived: boolean) => (archived ? ENDED : VERDICT);

export function noteText(row: Row, minHistory: number): string {
  switch (row.note) {
    case 'history': return `평소를 알려면 비슷한 지난 기록이 ${minHistory}번은 있어야 하는데 지금은 ${row.history}번이에요. 파일이 더 쌓이면 나와요.`;
    case 'peers': return '비교할 다른 사람이 너무 적어요(8명 이상 필요).';
    case 'coarse': return '파일을 올린 간격이 이 기간보다 길어서 정확히 알 수 없어요. 더 자주 올리거나 기간을 길게 나눠 보세요.';
    case 'coverage': return '이 기간의 절반 넘게 자료가 없어요. 새로 왔거나, 떠났거나, 총량이 줄어든 구간이 있어요.';
    case 'short': return '10분도 안 되는 짧은 기간이라 판단하지 않았어요.';
    case 'partial': return '기간이 다 지나지 않아 판단하지 않았어요. 적다고 해서 줄었다는 뜻이 아니에요.';
    default: return '';
  }
}

/** 무엇을 '평소'로 삼았는지 */
export function basisText(b: Basis, hours: number): string {
  const n = b.chosen.length;
  if (!n) return '비교할 지난 기록이 아직 없어요.';
  const name = b.kind === 'op' ? '작계' : '작계 사이';
  const head = !b.kind ? '' : b.kindShort ? `${name} 기록이 아직 적어서 모든 기간 중 ` : `지난 ${name} 중 `;
  const how = b.tier === 'time' ? `비슷한 시간대${b.varied ? '와 길이' : ''}의 지난 ${n}번`
    : b.tier === 'length' ? `길이가 비슷한 지난 ${n}번${hours < 20 ? '(시간대는 달라요)' : ''}`
      : b.varied ? `지난 ${n}번(길이나 시간대가 달라 참고만 하세요)` : `바로 앞의 ${n}번`;
  return `${head}${how}을 평소로 삼았어요.`;
}

export const signed = (pct: number): string => (!Number.isFinite(pct) ? '알 수 없음' : Math.abs(pct) < 0.5 ? '변화 없음' : `${Math.abs(pct).toFixed(0)}% ${pct > 0 ? '늘었어요' : '줄었어요'}`);
export const ago = (hours: number): string => (hours < 1 / 60 ? '방금' : `${fmtSpan(hours < 1 ? hours : Math.floor(hours))} 전`);
