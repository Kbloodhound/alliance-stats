import { type ComponentChildren, createContext } from 'preact';
import { useContext, useEffect, useId, useRef } from 'preact/hooks';
import type { Dataset } from '../core/analysis';
import type { Season } from '../core/season';
import type { FileEntry, State, Store } from '../data/store';
import type { Choice, Scope } from './scope';

export type Tab = 'home' | 'people' | 'ops' | 'guilds' | 'manage';
export interface ToastItem { id: number; text: string; bad?: boolean; action?: { label: string; run: () => void } }
export interface Ask { title: string; body?: ComponentChildren; yes: string; danger?: boolean }

export interface AppContext {
  store: Store;
  state: State;
  /** 보고 있는 시즌. 아래의 files, from, ds는 모두 이 시즌의 것만 담는다. */
  season: Season;
  files: FileEntry[];
  /** 이 시즌에서 빈틈없이 받아 둔 부분의 시작. Infinity면 아직 받는 중 */
  from: number;
  /** 시즌을 고른다. 마감한 시즌은 끝 시각, 현재 시즌은 null */
  pickSeason: (end: number | null) => void;
  /** 시즌 마감 창을 연다. */
  startClose: () => void;
  /** 자료가 없으면 null */
  ds: Dataset | null;
  choice: Choice;
  choose: (patch: Partial<Choice>) => void;
  scope: Scope | { error: string } | null;
  /** 비교하려고 체크한 사람 */
  picked: string[];
  pick: (name: string) => void;
  open: (names: string[]) => void;
  go: (tab: Tab, section?: string) => void;
  toast: (text: string, more?: Omit<ToastItem, 'id' | 'text'>) => void;
  ask: (question: Ask) => Promise<boolean>;
  /** 저장소 작업을 하고, 실패하면 쉬운 말로 알린다. */
  run: (work: () => Promise<void>) => Promise<boolean>;
  upload: (files: File[]) => void;
}
export const Context = createContext<AppContext>(null!);
export const useApp = () => useContext(Context);

export const MAX_PICK = 6;

/** 여러 개 중 하나를 고르는 버튼 줄 */
export function Chips<T extends string | number>({ label, options, value, onPick, small }: {
  label: string; options: readonly (readonly [T, ComponentChildren])[]; value: T | null; onPick: (v: T) => void; small?: boolean;
}) {
  return (
    <div class={`chips${small ? ' small' : ''}`} role="group" aria-label={label}>
      {options.map(([key, text]) => (
        <button key={key} type="button" class="chip" aria-pressed={key === value} onClick={() => onPick(key)}>{text}</button>
      ))}
    </div>
  );
}

export function Dialog({ title, onClose, children, wide }: { title: ComponentChildren; onClose: () => void; children: ComponentChildren; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => {
    const el = ref.current!;
    if (!el.open) el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog ref={ref} class={wide ? 'wide' : ''} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }}
      onMouseDown={(e) => { if (e.target === ref.current) onClose(); }}>
      <div class="dialog-box">
        <header><h2 id={id}>{title}</h2><button type="button" class="icon" aria-label="닫기" onClick={onClose}>✕</button></header>
        {children}
      </div>
    </dialog>
  );
}

export function PersonName({ name, note }: { name: string; note?: string }) {
  const { open } = useApp();
  return <button type="button" class="name" title={`${name} 자세히 보기`} onClick={() => open([name])}>{name}{note && <small> {note}</small>}</button>;
}

export function PickBox({ name }: { name: string }) {
  const { picked, pick } = useApp();
  return (
    <label class="pick"><input type="checkbox" checked={picked.includes(name)} onChange={() => pick(name)} aria-label={`${name} 비교에 넣기`} /></label>
  );
}

export const Empty = ({ children }: { children: ComponentChildren }) => <p class="empty">{children}</p>;

export function UploadButton({ label = 'CSV 올리기', big }: { label?: string; big?: boolean }) {
  const { upload } = useApp();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" class={`primary${big ? ' big' : ''}`} onClick={() => input.current!.click()}><span aria-hidden="true">⬆ </span>{label}</button>
      <input ref={input} type="file" multiple accept=".csv,.zip,text/csv" hidden data-testid="file" onChange={(e) => {
        const files = [...(e.currentTarget.files ?? [])];
        e.currentTarget.value = '';
        if (files.length) upload(files);
      }} />
    </>
  );
}

export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* 아래 방법으로 한 번 더 */ }
  const area = document.createElement('textarea');
  area.value = text;
  (document.querySelector('dialog[open]') ?? document.body).append(area);
  area.select();
  const ok = document.execCommand('copy');
  area.remove();
  return ok;
}
