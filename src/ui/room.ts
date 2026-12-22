/** 방 키 다루기. 키는 공유 링크의 # 뒤에만 있고, 이 기기의 저장 공간에만 기억한다. */
import { firebaseConfig } from '../firebase-config';

const SAVED = 'alliance-room';
const KEY = /^[A-Za-z0-9]{32,64}$/;
export const configured = !!firebaseConfig.projectId;

let current = '';
/** 저장 공간을 막아 둔 브라우저에서도 이번 접속은 되게 한다. */
const storage = {
  get: () => { try { return localStorage.getItem(SAVED) ?? ''; } catch { return ''; } },
  set: (v: string) => { try { if (v) localStorage.setItem(SAVED, v); else localStorage.removeItem(SAVED); } catch { /* 이번만 쓴다 */ } },
};

/** 주소나 붙여 넣은 글에서 키를 꺼낸다. 키 모양이 아니면 '' */
export function keyFrom(text: string): string {
  const key = /#r=([^&\s]*)/.exec(text)?.[1] ?? text.trim();
  return KEY.test(key) ? key : '';
}

export type Entry = { kind: 'demo' | 'setup' | 'nokey' | 'badkey' } | { kind: 'room'; key: string };

export function readEntry(): Entry {
  if (new URLSearchParams(location.search).has('demo')) return { kind: 'demo' };
  if (location.hash === '#setup') return { kind: 'setup' };
  if (!configured) return { kind: 'demo' };
  if (location.hash.startsWith('#r=')) {
    const key = keyFrom(location.hash);
    // 화면을 찍어 보내거나 방문 기록에 남아 키가 새지 않게 주소창에서 바로 지운다.
    history.replaceState(null, '', location.pathname + location.search);
    if (!key) return { kind: 'badkey' };
    current = key;
    return { kind: 'room', key };
  }
  current = keyFrom(storage.get());
  return current ? { kind: 'room', key: current } : { kind: 'nokey' };
}

/** 실제로 열린 방의 키만 기억한다. 잘못된 링크가 쓰던 링크를 덮어쓰지 않는다. */
export const rememberRoom = () => { if (current) storage.set(current); };
export const hasSavedRoom = () => !!keyFrom(storage.get());
export const linkFor = (key: string) => `${location.origin}${location.pathname}#r=${key}`;
export const shareLink = () => linkFor(current);
export const openKey = (key: string) => { location.hash = `r=${key}`; location.reload(); };

export async function forgetRoom(): Promise<void> {
  storage.set('');
  try {
    for (const { name } of await indexedDB.databases()) if (name?.startsWith('alliance-')) indexedDB.deleteDatabase(name);
  } catch { /* 지원하지 않는 브라우저 */ }
  location.replace(location.pathname);
}

/** 추측할 수 없는 40글자 키(약 238비트) */
export function newKey(): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let key = '';
  while (key.length < 40) for (const b of crypto.getRandomValues(new Uint8Array(64))) if (b < 248 && key.length < 40) key += letters[b % 62];
  return key;
}
