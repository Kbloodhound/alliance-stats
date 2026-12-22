/** 전체 백업(zip)과 되살리기. 방 키는 백업에 넣지 않는다. */
import { strFromU8, strToU8, unzipSync, Zip, ZipDeflate } from 'fflate';
import type { Link, Tag } from '../core/analysis';
import { applyTag } from '../core/events';
import { parseCsv } from '../core/parse';
import { inSeason, type Mark, type Season } from '../core/season';
import { stamp, unstamp } from '../core/time';
import { DEFAULT_SETTINGS, type Settings, type Store } from './store';

interface Manifest {
  format: 'alliance-stats-backup';
  version: 1;
  files: { path: string; t: string; name: string; on: boolean }[];
  tags: [string, string, Tag['kind'], string][];
  links: [string, string, string][];
  settings: Settings;
  /** 마감한 시즌 [마지막 파일 시각, 이름]. 시즌 기능이 없던 때의 백업에는 없다. */
  seasons?: [string, string][];
}
export type Progress = (done: number, total: number) => void;

const niceName = (t: number) => {
  const [, y, mo, d, h, mi, s] = /^(\d{4})(..)(..)(..)(..)(..)$/.exec(stamp(t))!;
  return `동맹 통계${y}년${mo}월${d}일${h}시${mi}분${s}초`;
};

/** season을 주면 그 시즌에서 쓰는 자료만 묶는다. 형식은 전체 백업과 같아서 그대로 되살릴 수 있다. */
export async function makeBackup(store: Store, progress: Progress = () => {}, season?: Season): Promise<Blob> {
  await (season ? store.ensure(season.after + 1000, season.until + 1000) : store.ensure(-Infinity));
  const { files, settings } = store.state;
  const kept = files.filter((f) => !f.empty && (!season || (f.on && inSeason(season, f.t))));
  const marks = store.state.marks.filter((m) => !season || m.end <= season.until);
  const tags = store.state.tags.filter((t) => !season || (t.end > season.after && t.start < season.until));
  const links = store.state.links.filter((l) => !season || inSeason(season, l.at));
  const chunks: BlobPart[] = [];
  let failure: Error | null = null;
  const zip = new Zip((error, data) => { if (error) failure = error; else chunks.push(data as BlobPart); });
  const add = (path: string, data: Uint8Array) => {
    const entry = new ZipDeflate(path, { level: 6 });
    zip.add(entry);
    entry.push(data, true);
  };
  const manifest: Manifest = {
    format: 'alliance-stats-backup', version: 1, files: [], settings,
    tags: tags.map((t) => [stamp(t.start), stamp(t.end), t.kind, t.name]), links: links.map((l) => [l.oldName, l.newName, stamp(l.at)]),
    seasons: marks.map((m) => [stamp(m.end), m.name]),
  };
  const used = new Set<string>();
  for (const [i, f] of kept.entries()) {
    let path = `${f.on ? '자료' : '휴지통'}/${niceName(f.t)}.csv`;
    if (used.has(path)) path = path.replace('.csv', ` ${f.hash.slice(0, 8)}.csv`);
    used.add(path);
    add(path, await store.raw(f.id));
    manifest.files.push({ path, t: stamp(f.t), name: f.name, on: f.on });
    if (i % 20 === 19) { progress(i + 1, kept.length); await new Promise((r) => setTimeout(r)); }
  }
  add('backup.json', strToU8(JSON.stringify(manifest)));
  zip.end();
  if (failure) throw failure;
  progress(kept.length, kept.length);
  return new Blob(chunks, { type: 'application/zip' });
}

export interface RestoreResult { saved: number; skipped: number; failed: string[]; /** 함께 되살린 시즌 구분의 수 */ seasons: number }
export class BackupError extends Error {}

export function readManifest(zip: Uint8Array): Manifest {
  try {
    const m = JSON.parse(strFromU8(unzipSync(zip, { filter: (f) => f.name === 'backup.json' && f.originalSize < 50e6 })['backup.json'])) as Manifest;
    if (m.format === 'alliance-stats-backup' && m.version === 1 && Array.isArray(m.files)) return m;
  } catch { /* 아래에서 알린다 */ }
  throw new BackupError('이 사이트에서 받은 백업 파일이 아니거나 손상됐어요. 백업할 때 받은 zip 파일을 그대로 넣어 주세요.');
}

/** 지금 있는 자료는 지우지 않고, 없는 것만 채운다. */
export async function restoreBackup(store: Store, zip: Uint8Array, progress: Progress = () => {}): Promise<RestoreResult> {
  const m = readManifest(zip);
  const result: RestoreResult = { saved: 0, skipped: 0, failed: [], seasons: 0 };
  let done = 0;
  for (let i = 0; i < m.files.length; i += 60) {
    const part = m.files.slice(i, i + 60), names = new Set(part.map((f) => f.path));
    const data = unzipSync(zip, { filter: (f) => names.has(f.name) && f.originalSize <= 1024 * 1024 });
    await eachLimit(part, 6, async (f) => {
      try {
        const t = unstamp(f.t), raw = data[f.path];
        if (t === null || !raw) throw new Error('내용이 없어요.');
        const r = await store.upload(raw, await parseCsv(raw), t, String(f.name), f.on !== false);
        if (r.status === 'saved' || r.status === 'restored') result.saved++;
        else if (r.status === 'duplicate') result.skipped++;
        else result.failed.push(r.message);
      } catch (e) {
        result.failed.push(`${f.path}: ${(e as Error).message}`);
      }
      progress(++done, m.files.length);
    });
  }
  const tags = m.tags.flatMap(([a, b, kind, name]): Tag[] => {
    const start = unstamp(a), end = unstamp(b);
    return start !== null && end !== null && end > start ? [{ start, end, kind: kind === 'op' ? 'op' : 'between', name: String(name) }] : [];
  });
  if (tags.length) {
    await store.changeTags((now) => tags.reduce((all, t) => (now.some((x) => x.start < t.end && x.end > t.start) ? all : applyTag(all, t.start, t.end, t.kind, t.name)), now));
  }
  const links = m.links.flatMap(([oldName, newName, at]): Link[] => (unstamp(at) !== null ? [{ oldName, newName, at: unstamp(at)! }] : []));
  if (links.length) await store.changeLinks((now) => [...now, ...links.filter((l) => !now.some((x) => x.oldName === l.oldName && x.at === l.at))]);
  const marks = (Array.isArray(m.seasons) ? m.seasons : []).flatMap(([end, name]): Mark[] => (unstamp(String(end)) !== null && name ? [{ end: unstamp(String(end))!, name: String(name) }] : []));
  if (marks.length) result.seasons = await store.addSeasons(marks);
  // 설정은 아직 손대지 않은 방에만 되살린다.
  if (JSON.stringify(store.state.settings) === JSON.stringify(DEFAULT_SETTINGS)) await store.saveSettings({ ...DEFAULT_SETTINGS, ...m.settings });
  return result;
}

/** 한 번에 몇 개씩만 동시에 처리한다. */
export async function eachLimit<T>(items: T[], size: number, work: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; await work(items[i], i); }
  }));
}
