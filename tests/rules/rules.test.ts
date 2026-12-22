/** 보안 규칙 시험. Firebase 에뮬레이터에서만 돈다(실제 프로젝트에는 연결하지 않는다). */
import { readFileSync } from 'node:fs';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  Bytes, collection, collectionGroup, deleteDoc, doc, type Firestore, getDoc, getDocs, orderBy, query, runTransaction, serverTimestamp, setDoc,
  setLogLevel, Timestamp, updateDoc, where, writeBatch,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, test } from 'vitest';

const ROOM = 'TestRoomKey0123456789abcdefABCDEF012345', OTHER = 'NoSuchRoom0123456789abcdefABCDEF0123456';
const SHORT = 'short';
const T = '20260307180055', HASH = 'ab'.repeat(32), HASH2 = 'cd'.repeat(32);
const idOf = (h = HASH, t = T) => `${t}_${h.slice(0, 16)}`;
const gz = (n = 100) => Bytes.fromUint8Array(new Uint8Array(n).fill(7));
const file = (over: object = {}) => ({ t: T, h: HASH, n: 200, f: '합성.csv', gz: gz(), on: true, up: serverTimestamp(), rev: serverTimestamp(), ...over });

let env: RulesTestEnvironment, db: Firestore;
const at = (path: string, room = ROOM) => doc(db, `rooms/${room}/${path}`);
/** 켜진 파일 올리기: 파일과 자리표를 함께 쓴다. */
function upload(data: any = file(), id = `${data.t}_${String(data.h).slice(0, 16)}`, room = ROOM, lock: object | null = { id }) {
  const b = writeBatch(db);
  b.set(at(`files/${id}`, room), data);
  if (lock) b.set(at(`locks/${data.t}`, room), lock);
  return b.commit();
}
function trash(id = idOf(), t = T) {
  const b = writeBatch(db);
  b.update(at(`files/${id}`), { on: false, rev: serverTimestamp() });
  b.delete(at(`locks/${t}`));
  return b.commit();
}
function restore(id = idOf(), t = T) {
  const b = writeBatch(db);
  b.update(at(`files/${id}`), { on: true, rev: serverTimestamp() });
  b.set(at(`locks/${t}`), { id });
  return b.commit();
}
const purge = (id = idOf()) => updateDoc(at(`files/${id}`), { gz: gz(0), rev: serverTimestamp() });

beforeAll(async () => {
  setLogLevel('silent');
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080').split(':');
  env = await initializeTestEnvironment({ projectId: 'demo-alliance-rules', firestore: { rules: readFileSync('firestore.rules', 'utf8'), host, port: Number(port) } });
  db = env.unauthenticatedContext().firestore() as unknown as Firestore;
});
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (c) => {
    await setDoc(doc(c.firestore() as unknown as Firestore, `rooms/${ROOM}`), {});
    await setDoc(doc(c.firestore() as unknown as Firestore, `rooms/${SHORT}`), {});
  });
});
afterAll(() => env.cleanup());

describe('방', () => {
  test('목록 조회, 만들기, 고치기, 지우기는 모두 거부', async () => {
    await assertFails(getDocs(collection(db, 'rooms')));
    await assertFails(getDocs(query(collection(db, 'rooms'), where('__name__', '>=', 'T'))));
    await assertFails(setDoc(doc(db, `rooms/${OTHER}`), {}));
    await assertFails(setDoc(doc(db, `rooms/${ROOM}`), { a: 1 }));
    await assertFails(deleteDoc(doc(db, `rooms/${ROOM}`)));
  });
  test('키를 알면 있는지 확인할 수 있고, 짧은 키는 방으로 인정하지 않는다', async () => {
    await assertSucceeds(getDoc(doc(db, `rooms/${ROOM}`)));
    await assertSucceeds(getDoc(doc(db, `rooms/${OTHER}`)));
    await assertFails(getDoc(doc(db, `rooms/${SHORT}`)));
    await assertFails(getDocs(collection(db, `rooms/${SHORT}/files`)));
  });
  test('없는 방의 하위 자료는 읽기도 쓰기도 거부', async () => {
    await assertFails(getDocs(collection(db, `rooms/${OTHER}/files`)));
    await assertFails(getDoc(at('meta/tags', OTHER)));
    await assertFails(upload(file(), undefined, OTHER));
    await assertFails(setDoc(at('meta/tags', OTHER), { json: '[]', rev: serverTimestamp() }));
  });
  test('컬렉션 그룹 조회와 정해지지 않은 경로는 거부', async () => {
    await upload();
    for (const name of ['files', 'locks', 'meta', 'rooms']) await assertFails(getDocs(collectionGroup(db, name)));
    await assertFails(getDocs(collection(db, `rooms/${ROOM}/locks`)));
    await assertFails(getDoc(at('secret/a')));
    await assertFails(setDoc(at('secret/a'), { a: 1 }));
    await assertFails(setDoc(at(`files/${idOf()}/deep/a`), { a: 1 }));
    await assertFails(getDoc(doc(db, 'anything/a')));
    await assertFails(setDoc(doc(db, 'anything/a'), { a: 1 }));
  });
});

describe('파일', () => {
  test('올바른 파일은 올리고 읽을 수 있다', async () => {
    await assertSucceeds(upload());
    await assertSucceeds(getDoc(at(`files/${idOf()}`)));
    await assertSucceeds(getDoc(at(`locks/${T}`)));
    await assertSucceeds(getDocs(query(collection(db, `rooms/${ROOM}/files`), where('rev', '>', new Timestamp(0, 0)), orderBy('rev'))));
    await assertSucceeds(getDocs(query(collection(db, `rooms/${ROOM}/files`), where('t', '<', T), orderBy('t'))));
  });
  test('형식이 틀린 문서는 거부', async () => {
    const bad: Record<string, object> = {
      '남는 필드': { extra: 1 }, '시각 형식': { t: '2026-03-07' }, '지문 형식': { h: 'xyz' }, '인원 0': { n: 0 }, '인원 초과': { n: 1001 },
      '인원이 글자': { n: '200' }, '긴 파일명': { f: 'a'.repeat(301) }, '내용이 글자': { gz: 'abc' }, '빈 내용': { gz: gz(0) }, '너무 큰 내용': { gz: gz(400001) },
      'on이 글자': { on: 'yes' }, '시각 조작': { rev: new Timestamp(1, 0) }, '올린 시각 조작': { up: new Timestamp(1, 0) },
    };
    for (const [name, over] of Object.entries(bad)) {
      await assertFails(upload(file(over), idOf())).catch(() => { throw new Error(`거부해야 하는데 통과함: ${name}`); });
    }
    const { f: _f, ...missing } = file();
    await assertFails(upload(missing, idOf()));
    await assertFails(upload(file(), idOf(HASH2)));
    await assertFails(upload(file(), 'free-name'));
    await assertSucceeds(upload(file({ gz: gz(400000) })));
  });
  test('같은 시각에는 한 파일만 켤 수 있다', async () => {
    await assertFails(upload(file(), idOf(), ROOM, null));
    await assertSucceeds(upload());
    await assertFails(upload(file({ h: HASH2 }), idOf(HASH2), ROOM, null));
    await assertFails(upload(file({ h: HASH2 })));
    await assertFails(setDoc(at(`locks/${T}`), { id: idOf(HASH2) }));
    await assertFails(deleteDoc(at(`locks/${T}`)));
    await assertSucceeds(trash());
    await assertSucceeds(upload(file({ h: HASH2 })));
    await assertFails(restore());
  });
  test('여러 명이 동시에 올려도 하나만 저장된다', async () => {
    const hashes = ['11', '22', '33', '44'].map((x) => x.repeat(32));
    const results = await Promise.all(hashes.map((h) => runTransaction(db, async (tx) => {
      if ((await tx.get(at(`locks/${T}`))).exists()) return 'taken';
      tx.set(at(`files/${idOf(h)}`), file({ h }));
      tx.set(at(`locks/${T}`), { id: idOf(h) });
      return 'saved';
    }).catch(() => 'taken')));
    if (results.filter((r) => r === 'saved').length !== 1) throw new Error(results.join());
    if ((await getDocs(collection(db, `rooms/${ROOM}/files`))).size !== 1) throw new Error('파일이 하나가 아님');
  });
  test('휴지통, 되돌리기, 완전히 비우기, 다시 올리기', async () => {
    await upload();
    await assertFails(purge());
    await assertFails(updateDoc(at(`files/${idOf()}`), { on: false, rev: serverTimestamp() }));
    await assertSucceeds(trash());
    await assertSucceeds(restore());
    await assertSucceeds(trash());
    await assertFails(updateDoc(at(`files/${idOf()}`), { on: true, rev: serverTimestamp() }));
    await assertSucceeds(purge());
    await assertFails(restore());
    await assertSucceeds(upload());
  });
  test('원본 내용은 고치거나 바로 지울 수 없다', async () => {
    await upload();
    for (const over of [{ gz: gz(50) }, { n: 5 }, { f: 'x' }, { h: HASH2 }, { t: '20260307180056' }]) {
      await assertFails(updateDoc(at(`files/${idOf()}`), { ...over, rev: serverTimestamp() }));
    }
    await assertFails(deleteDoc(at(`files/${idOf()}`)));
    await trash();
    await assertFails(updateDoc(at(`files/${idOf()}`), { gz: gz(50), rev: serverTimestamp() }));
    await assertFails(deleteDoc(at(`files/${idOf()}`)));
    await assertFails(upload(file({ n: 5 })));
  });
  test('휴지통 상태로 바로 올릴 수 있다(백업 되살리기)', async () => {
    await assertSucceeds(setDoc(at(`files/${idOf()}`), file({ on: false })));
  });
});

describe('꼬리표·연결·설정', () => {
  const ok = () => ({ json: '[]', rev: serverTimestamp() });
  test('정해진 이름과 형식만 받는다', async () => {
    for (const name of ['tags', 'links', 'settings']) {
      await assertSucceeds(setDoc(at(`meta/${name}`), ok()));
      await assertSucceeds(setDoc(at(`meta/${name}`), { ...ok(), json: '[1]' }));
      await assertSucceeds(getDoc(at(`meta/${name}`)));
    }
    await assertFails(setDoc(at('meta/other'), ok()));
    await assertSucceeds(getDocs(collection(db, `rooms/${ROOM}/meta`)));
    await assertFails(setDoc(at('meta/tags'), { ...ok(), more: 1 }));
    await assertFails(setDoc(at('meta/tags'), { ...ok(), json: 5 }));
    await assertFails(setDoc(at('meta/tags'), { ...ok(), json: 'a'.repeat(500001) }));
    await assertFails(setDoc(at('meta/tags'), { ...ok(), rev: new Timestamp(1, 0) }));
    await assertFails(deleteDoc(at('meta/tags')));
  });
  // 시즌 구분은 설정 문서에 함께 담으므로 지금 게시된 규칙 그대로 쓸 수 있다.
  const seasons = (list: [string, string][]) => ({ json: JSON.stringify({ resetDay: 0, resetHour: 0, opMin: 30, opMax: 120, seasons: list }), rev: serverTimestamp() });
  test('시즌 구분을 설정에 담아 저장하고, 두 사람이 함께 마감하면 한 사람 것만 남는다', async () => {
    await assertSucceeds(setDoc(at('meta/settings'), seasons([])));
    const close = (name: string) => runTransaction(db, async (tx) => {
      const now = JSON.parse((await tx.get(at('meta/settings'))).get('json')).seasons;
      if (now.length) return 'late';
      tx.set(at('meta/settings'), seasons([[T, name]]));
      return 'closed';
    }).catch(() => 'late');
    const results = await Promise.all(['가', '나', '다'].map(close));
    if (results.filter((r) => r === 'closed').length !== 1) throw new Error(results.join());
  });
  test('휴지통에 넣을 때 시즌 구분을 함께 확인하는 거래가 통과한다', async () => {
    const drop = () => runTransaction(db, async (tx) => {
      await tx.get(at('meta/settings'));
      await tx.get(at(`files/${idOf()}`));
      tx.update(at(`files/${idOf()}`), { on: false, rev: serverTimestamp() });
      tx.delete(at(`locks/${T}`));
    });
    await upload();
    await assertSucceeds(drop()); // 설정 문서가 아직 없는 방
    await restore();
    await setDoc(at('meta/settings'), seasons([]));
    await assertSucceeds(drop());
  });
});
