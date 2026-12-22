/** 화면이 쓰는 자료 창고의 공통 부분. 실제 저장은 firestore.ts(진짜)와 memory.ts(체험용)가 맡는다. */
import { gunzipSync, gzipSync } from 'fflate';
import type { Kind, Link, Snapshot, Tag } from '../core/analysis';
import { MAX_BYTES, type Parsed, readSheet, type Sheet } from '../core/parse';
import { cleanName, closeSeason, extendSeason, inSeason, isArchived, type Mark, mergeMarks, renameSeason, reopenSeason, type Season } from '../core/season';
import { fmt, HOUR, nowKst, stamp, unstamp } from '../core/time';
import { filledFrom, type Span } from './spans';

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

export type Problem = 'offline' | 'denied' | 'nodb' | 'noroom' | 'quota' | 'config' | 'full' | 'archived' | 'season' | 'unknown';
export const PROBLEM_TEXT: Record<Problem, string> = {
  offline: '인터넷에 연결할 수 없어요. 와이파이나 데이터를 확인한 뒤 다시 해 주세요.',
  denied: '저장소가 아직 준비되지 않았거나 요청을 거절했어요. 새로고침해도 그대로면 링크를 준 분에게 알려 주세요.',
  nodb: '아직 저장소가 준비되지 않았어요. 사이트 주인에게 알려 주세요.',
  noroom: '이 링크의 자료방을 찾을 수 없어요. 링크가 잘렸거나 예전 링크일 수 있어요. 새 링크를 받아 주세요.',
  quota: '오늘 쓸 수 있는 무료 사용량을 다 썼어요. 매일 오후 4~5시쯤 다시 채워져요. 그때 다시 해 주세요.',
  config: '사이트 설정값이 맞지 않아요. 사이트 주인에게 알려 주세요.',
  full: '저장할 수 있는 양을 넘었어요. 오래된 작계 표시를 지운 뒤 다시 해 주세요.',
  archived: '보관된 시즌의 자료는 지울 수 없어요. 꼭 지워야 하면 자료 관리에서 먼저 마감을 취소해 주세요.',
  season: '그사이 다른 분이 시즌을 바꿨어요. 바뀐 화면을 확인한 뒤 다시 해 주세요.',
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
  /** 마감한 시즌들(오래된 순서) */
  marks: Mark[];
  /** 이 시각부터의 자료를 모두 갖고 있다. -Infinity면 전부 갖고 있다. */
  from: number;
  /** from보다 앞의 자료 가운데 따로 받아 둔 때 */
  spans: Span[];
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
};
/**
 * 시즌 구분은 설정과 같은 문서에 담는다. 보안 규칙을 바꾸지 않아도 되고, 옛 화면은 모르는 항목을 그냥 지나친다.
 * 둘 중 하나를 고칠 때 다른 하나를 지우지 않게 늘 함께 읽어서 쓴다.
 */
const packSettings = (s: Settings, marks: Mark[] | null) => JSON.stringify(marks ? { ...s, seasons: marks.map((m) => [stamp(m.end), m.name]) } : s);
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
  /** 시즌을 한 번도 나누지 않았거나, 시즌을 모르는 옛 화면이 설정을 저장했으면 null */
  marks: (text?: string): Mark[] | null => {
    let v: any = null;
    try { v = JSON.parse(text ?? '{}'); } catch { /* 없는 것으로 본다 */ }
    if (!Array.isArray(v?.seasons)) return null;
    const found = new Map<number, Mark>();
    for (const x of v.seasons) {
      const end = Array.isArray(x) ? unstamp(String(x[0])) : null, name = Array.isArray(x) ? cleanName(String(x[1] ?? '')) : '';
      if (end !== null && name) found.set(end, { end, name });
    }
    return [...found.values()].sort((a, b) => a.end - b.end);
  },
};

export abstract class Store {
  abstract readonly demo: boolean;
  state: State = {
    phase: 'loading', online: false, files: [], tags: [], links: [], settings: DEFAULT_SETTINGS, marks: [], from: -Infinity, spans: [], loadingOlder: false,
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
  /** [a, b) 때의 자료가 필요하다. 없는 부분만 받아 온다. */
  abstract ensure(a: number, b?: number): Promise<void>;
  /** 올린 그대로의 원본 */
  abstract raw(id: string): Promise<Uint8Array>;
  protected abstract commitFile(id: string, t: number, parsed: Parsed, name: string, gz: Uint8Array, on: boolean): Promise<CommitStatus>;
  /** 켜거나(되돌리기) 끈다(휴지통). 되돌릴 자리에 다른 파일이 있으면 false. force가 아니면 보관된 시즌의 자료는 끄지 않는다. */
  protected abstract switchFile(id: string, t: number, on: boolean, force?: boolean): Promise<boolean>;
  protected abstract emptyFile(id: string): Promise<void>;
  /** change가 null을 돌려주면 아무것도 쓰지 않는다. */
  protected abstract updateMeta(name: MetaName, change: (json?: string) => string | null): Promise<void>;
  /** 저장소의 최신 설정 글로 확인한다. 보관된 시즌의 자료면 멈춘다. */
  protected refuseArchived(settingsJson: string | undefined, t: number): void {
    if (isArchived(readMeta.marks(settingsJson) ?? [], t)) throw new StoreError('archived');
  }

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

  /** undo: 방금 이 창에서 올린 것을 되돌릴 때만 쓴다. 보관된 시즌에 잘못 올린 것도 뺄 수 있어야 한다. */
  async trash(ids: string[], undo = false): Promise<void> {
    for (const id of ids) {
      this.mine.add(`${id}off`);
      await this.switchFile(id, this.entry(id).t, false, undo && this.mine.has(`${id}on`));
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
    return this.updateMeta('settings', (text) => packSettings(settings, readMeta.marks(text)));
  }

  /** 시즌 구분을 저장소의 최신 상태에서 바꾼다. 두 사람이 함께 눌러도 한 사람 것만 되고 다른 쪽은 안내를 받는다. */
  private changeMarks(change: (marks: Mark[]) => Mark[] | null): Promise<void> {
    return this.updateMeta('settings', (text) => {
      const next = change(readMeta.marks(text) ?? []);
      if (!next) throw new StoreError('season');
      return this.myMarks = packSettings(readMeta.settings(text), next);
    });
  }
  /** 이 창에서 마지막으로 쓴 시즌 구분. 다른 사람이 바꾼 것만 알리는 데 쓴다. */
  private myMarks = '';
  changedHere = (marks: Mark[]) => JSON.stringify(readMeta.marks(this.myMarks)) === JSON.stringify(marks);

  closeSeason = (after: number, end: number, name: string) => this.changeMarks((m) => closeSeason(m, after, end, name));
  reopenSeason = (end: number) => this.changeMarks((m) => reopenSeason(m, end));
  renameSeason = (end: number, name: string) => this.changeMarks((m) => renameSeason(m, end, name));
  extendSeason = (end: number, to: number) => this.changeMarks((m) => extendSeason(m, end, to));
  /** 백업에 든 시즌을 붙이고, 새로 붙인 수를 돌려준다. */
  async addSeasons(saved: Mark[]): Promise<number> {
    let added = 0;
    await this.changeMarks((m) => { const next = mergeMarks(m, saved); added = next.length - m.length; return next; });
    return added;
  }
  /** 시즌을 모르는 옛 화면이 설정을 저장하면 시즌 구분이 빠진다. 알고 있던 구분을 다시 넣는다. */
  protected healMarks(known: Mark[]): Promise<void> {
    return this.updateMeta('settings', (text) => (readMeta.marks(text) ? null : packSettings(readMeta.settings(text), known)));
  }
}

/** 한 시즌에서 빈틈없이 받아 둔 부분의 시작. 아직 하나도 받지 않았으면 Infinity */
export function loadedFrom(s: State, season: Season): number {
  const from = filledFrom([...s.spans, [s.from, Infinity]], season.until === Infinity ? Infinity : season.until + 1000);
  return from >= season.until ? Infinity : from; // 현재 시즌과 함께 받은 마지막 파일 하나뿐이면 아직 받지 않은 것이다
}
/** 분석에 쓰는 파일들. 시즌을 주면 그 시즌의 것만 돌려준다. */
export function snapshotsOf(s: State, season?: Season): Snapshot[] {
  const from = season ? loadedFrom(s, season) : s.from;
  return s.files.flatMap((f) => (f.on && f.sheet && f.t >= from && (!season || inSeason(season, f.t)) ? [{ t: f.t, sheet: f.sheet }] : []));
}
export const kindName: Record<Kind, string> = { op: '작계', between: '작계 사이', '': '표시 없음' };
