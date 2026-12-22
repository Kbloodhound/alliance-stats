/** 화면이 쓰는 자료 창고의 공통 부분. 실제 저장은 firestore.ts(진짜)와 memory.ts(체험용)가 맡는다. */
import { gunzipSync, gzipSync } from 'fflate';
import type { Kind, Link, Snapshot, Tag } from '../core/analysis';
import { MAX_BYTES, type Parsed, readSheet, type Sheet } from '../core/parse';
import { fmt, HOUR, nowKst, stamp, unstamp } from '../core/time';

export interface FileEntry {
  id: string;
  /** 자료 시각 */
  t: number;
  hash: string;
  people: number;
  name: string;
  /** false면 휴지통 */
  on: boolean;
  uploadedAt: number;
  changedAt: number;
  /** 완전히 지워 내용이 없는 파일 */
  empty: boolean;
  /** 읽을 수 없는 파일 */
  broken?: boolean;
  sheet?: Sheet;
}
export interface Settings { resetDay: number; resetHour: number; opMin: number; opMax: number }
export const DEFAULT_SETTINGS: Settings = { resetDay: 0, resetHour: 0, opMin: 30, opMax: 120 };

export type Problem = 'offline' | 'denied' | 'nodb' | 'noroom' | 'quota' | 'config' | 'full' | 'unknown';
export const PROBLEM_TEXT: Record<Problem, string> = {
  offline: '인터넷에 연결할 수 없어요. 와이파이나 데이터를 확인한 뒤 다시 해 주세요.',
  denied: '저장소가 아직 준비되지 않았거나 요청을 거절했어요. 새로고침해도 그대로면 링크를 준 분에게 알려 주세요.',
  nodb: '아직 저장소가 준비되지 않았어요. 사이트 주인에게 알려 주세요.',
  noroom: '이 링크의 자료방을 찾을 수 없어요. 링크가 잘렸거나 예전 링크일 수 있어요. 새 링크를 받아 주세요.',
  quota: '오늘 쓸 수 있는 무료 사용량을 다 썼어요. 매일 오후 4~5시쯤 다시 채워져요. 그때 다시 해 주세요.',
  config: '사이트 설정값이 맞지 않아요. 사이트 주인에게 알려 주세요.',
  full: '저장할 수 있는 양을 넘었어요. 오래된 작계 표시를 지운 뒤 다시 해 주세요.',
  unknown: '알 수 없는 문제가 생겼어요. 잠시 뒤 새로고침해 주세요.',
};
/** 화면에 그대로 보여줘도 되는 오류. 저장소가 준 원래 오류 글에는 방 키가 섞일 수 있어 쓰지 않는다. */
export class StoreError extends Error {
  constructor(public kind: Problem) { super(PROBLEM_TEXT[kind]); }
}

export interface State {
  phase: 'loading' | 'ready' | 'error';
  problem?: Problem;
  online: boolean;
  files: FileEntry[];
  tags: Tag[];
  links: Link[];
  settings: Settings;
  /** 이 시각부터의 자료를 모두 갖고 있다. -Infinity면 전부 갖고 있다. */
  from: number;
  loadingOlder: boolean;
}

export interface SaveResult {
  status: 'saved' | 'restored' | 'duplicate' | 'conflict' | 'invalid';
  message: string;
  warnings: string[];
  t: number;
}
export type CommitStatus = 'saved' | 'restored' | 'duplicate' | 'conflict';
export type MetaName = 'tags' | 'links' | 'settings';

export const fileId = (t: number, hash: string) => `${stamp(t)}_${hash.slice(0, 16)}`;
export const MAX_GZ = 400_000;

/** 남이 올린 내용을 푸는 곳이므로, 작은 파일로 부풀려 놓은 것에 메모리를 다 쓰지 않게 크기를 먼저 본다. */
export function unpack(gz: Uint8Array): Uint8Array {
  const size = new DataView(gz.buffer, gz.byteOffset + gz.length - 4, 4).getUint32(0, true);
  if (size > MAX_BYTES) throw new Error('too big');
  return gunzipSync(gz, { out: new Uint8Array(size) });
}
export const unpackSheet = (gz: Uint8Array): Sheet => readSheet(unpack(gz)).sheet;

// ------------------------------------------------------------ 꼬리표·연결·설정을 글자로 바꾸기
const json = {
  tags: (tags: Tag[]) => JSON.stringify(tags.map((t) => [stamp(t.start), stamp(t.end), t.kind === 'op' ? 'o' : 'b', t.name])),
  links: (links: Link[]) => JSON.stringify(links.map((l) => [l.oldName, l.newName, stamp(l.at)])),
  settings: (s: Settings) => JSON.stringify(s),
};
const list = (text: string | undefined): any[] => {
  try { const v = JSON.parse(text ?? '[]'); return Array.isArray(v) ? v.filter(Array.isArray) : []; } catch { return []; }
};
const int = (v: unknown, lo: number, hi: number, fallback: number) => (Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? v as number : fallback);
/** 남이 저장한 내용이므로 형식이 틀린 항목은 버린다. */
export const readMeta = {
  tags: (text?: string): Tag[] => list(text).flatMap(([a, b, k, name]): Tag[] => {
    const start = unstamp(String(a)), end = unstamp(String(b));
    return start !== null && end !== null && end > start ? [{ start, end, kind: k === 'o' ? 'op' : 'between', name: String(name ?? '').slice(0, 40) }] : [];
  }).sort((a, b) => a.start - b.start),
  links: (text?: string): Link[] => list(text).flatMap(([a, b, t]): Link[] => {
    const at = unstamp(String(t));
    return at !== null && typeof a === 'string' && typeof b === 'string' && a !== b ? [{ oldName: a, newName: b, at }] : [];
  }).sort((a, b) => a.at - b.at),
  settings: (text?: string): Settings => {
    let v: any = null;
    try { v = JSON.parse(text ?? '{}'); } catch { /* 기본값 */ }
    const s = { ...DEFAULT_SETTINGS };
    if (v && typeof v === 'object') {
      s.resetDay = int(v.resetDay, 0, 6, 0);
      s.resetHour = int(v.resetHour, 0, 23, 0);
      s.opMin = int(v.opMin, 5, 600, 30);
      s.opMax = int(v.opMax, 5, 600, 120);
      if (s.opMin >= s.opMax) [s.opMin, s.opMax] = [30, 120];
    }
    return s;
  },
};

export abstract class Store {
  abstract readonly demo: boolean;
  state: State = {
    phase: 'loading', online: false, files: [], tags: [], links: [], settings: DEFAULT_SETTINGS, from: -Infinity, loadingOlder: false,
  };
  /** 이 창에서 한 일(파일 번호 + on/off). 다른 사람이 한 일만 알리는 데 쓴다. */
  readonly mine = new Set<string>();
  private listeners = new Set<() => void>();

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  protected set(patch: Partial<State>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  abstract start(): Promise<void>;
  /** 이 시각부터의 자료가 필요하다. 없으면 더 받아 온다. */
  abstract ensureFrom(t: number): Promise<void>;
  /** 올린 그대로의 원본 */
  abstract raw(id: string): Promise<Uint8Array>;
  protected abstract commitFile(id: string, t: number, parsed: Parsed, name: string, gz: Uint8Array, on: boolean): Promise<CommitStatus>;
  /** 켜거나(되돌리기) 끈다(휴지통). 되돌릴 자리에 다른 파일이 있으면 false */
  protected abstract switchFile(id: string, t: number, on: boolean): Promise<boolean>;
  protected abstract emptyFile(id: string): Promise<void>;
  protected abstract updateMeta(name: MetaName, change: (json?: string) => string): Promise<void>;

  /** 파일 하나를 저장한다. on=false는 백업의 휴지통 자료를 되살릴 때만 쓴다. */
  async upload(raw: Uint8Array, parsed: Parsed, t: number, name: string, on = true): Promise<SaveResult> {
    t = Math.floor(t / 1000) * 1000;
    const when = fmt(t), result = (status: SaveResult['status'], message: string, warnings: string[] = []) => ({ status, message, warnings, t });
    if (t > nowKst() + HOUR) return result('invalid', `파일 시각(${when})이 지금보다 미래예요. 기기의 시계나 파일 이름을 확인해 주세요. 저장하지 않았어요.`);
    if (stamp(t) < '20000101000000') return result('invalid', '파일 시각이 너무 옛날이에요. 시각을 다시 확인해 주세요.');
    const gz = gzipSync(raw, { mtime: 0, level: 9 });
    if (gz.length > MAX_GZ) return result('invalid', '파일이 너무 커서 저장할 수 없어요. 게임에서 받은 파일이 맞는지 확인해 주세요.');
    const warnings = [...parsed.warnings];
    const twin = this.state.files.find((f) => f.on && f.hash === parsed.hash && f.t !== t);
    if (twin) warnings.push(`${fmt(twin.t)} 자료와 내용이 완전히 같아요. 시각을 잘못 넣었다면 자료 관리에서 지워 주세요.`);
    this.mine.add(`${fileId(t, parsed.hash)}on`);
    switch (await this.commitFile(fileId(t, parsed.hash), t, parsed, name.slice(0, 300), gz, on)) {
      case 'saved': return result('saved', `${when} 자료를 저장했어요. ${parsed.sheet.names.length}명`, warnings);
      case 'restored': return result('restored', `${when} 자료를 휴지통에서 되돌렸어요.`);
      case 'duplicate': return result('duplicate', `${when} 자료는 이미 있어서 건너뛰었어요.`);
      case 'conflict': return result('conflict', `${when} 자료가 이미 있는데 내용이 달라요. 먼저 있던 자료를 그대로 두었어요. 새 파일이 맞다면 자료 관리에서 기존 파일을 지운 뒤 다시 올려 주세요.`);
    }
  }

  async trash(ids: string[]): Promise<void> {
    for (const id of ids) {
      this.mine.add(`${id}off`);
      await this.switchFile(id, this.entry(id).t, false);
    }
  }
  async restore(id: string): Promise<boolean> {
    this.mine.add(`${id}on`);
    return this.switchFile(id, this.entry(id).t, true);
  }
  async purge(ids: string[]): Promise<void> {
    for (const id of ids) await this.emptyFile(id);
  }
  entry(id: string): FileEntry {
    const found = this.state.files.find((f) => f.id === id);
    if (!found) throw new StoreError('unknown');
    return found;
  }

  changeTags(change: (tags: Tag[]) => Tag[]): Promise<void> {
    return this.updateMeta('tags', (text) => json.tags(change(readMeta.tags(text))));
  }
  changeLinks(change: (links: Link[]) => Link[]): Promise<void> {
    return this.updateMeta('links', (text) => json.links(change(readMeta.links(text))));
  }
  saveSettings(settings: Settings): Promise<void> {
    return this.updateMeta('settings', () => json.settings(settings));
  }
}

/** 분석에 쓰는 파일들 */
export const snapshotsOf = (s: State): Snapshot[] => s.files.flatMap((f) => (f.on && f.sheet && f.t >= s.from ? [{ t: f.t, sheet: f.sheet }] : []));
export const kindName: Record<Kind, string> = { op: '작계', between: '작계 사이', '': '표시 없음' };
