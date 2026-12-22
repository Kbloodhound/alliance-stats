/** 링크와 비밀 키, 체험 모드, 설정 도우미 */
import { check, demoFiles, EMULATOR, main, makeRoom, newRoom, open, ready, removeRoom, seed, tab } from './lib.mjs';

await main(async ({ url, browser }) => {
  const key = await makeRoom();
  await seed(key, demoFiles(6, { members: 50 }));
  const own = new URL(url).host;

  await Promise.all([
    (async () => {
      const w = await open(browser, url);
      await w.page.getByText('받은 링크로 접속해 주세요').waitFor();
      check(!w.hosts.has(EMULATOR), '키가 없으면 저장소에 연결하지 않고 안내한다');
      await w.page.getByLabel('받은 링크 붙여 넣기').fill('엉뚱한 글');
      await w.page.getByRole('button', { name: '들어가기' }).click();
      await w.page.getByText('링크가 맞지 않아요').waitFor();
      await w.page.getByLabel('받은 링크 붙여 넣기').fill(`여기요 ${url}#r=${key}`);
      await w.page.getByRole('button', { name: '들어가기' }).click();
      await ready(w.page);
      check(true, '링크를 붙여 넣어 들어간다');
      check(!w.page.url().includes(key), '주소창에서 키가 바로 사라진다');
      await w.page.reload();
      await ready(w.page);
      check(true, '새로고침해도 기기가 기억한다');
      const html = await w.page.content(), stores = await w.page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name).join());
      check(!html.includes(key) && !stores.includes(key), '화면과 보관함 이름에 키가 없다');
      check([...w.hosts].every((h) => h === own || h === EMULATOR), `사이트와 저장소 말고는 연결하지 않는다 ${[...w.hosts]}`);
      check(!w.problems.join().includes(key), '콘솔에 키가 없다');
      // 잘못된 링크가 쓰던 링크를 덮어쓰지 않는다
      await w.page.goto(`${url}?x#r=${newRoom()}`);
      await w.page.getByText('이 링크의 자료방을 찾을 수 없어요').waitFor();
      check(await w.page.getByTestId('demo').count() === 0, '연결하지 못해도 체험 자료로 넘어가지 않는다');
      await w.page.goto(url);
      await ready(w.page);
      check(true, '잘못된 링크를 눌러도 쓰던 링크는 그대로다');
      await tab(w.page, '자료 관리');
      await w.page.locator('#share summary').click();
      await w.context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await w.page.getByRole('button', { name: '공유 링크 복사' }).click();
      await w.page.getByText('링크를 복사했어요').waitFor();
      check(await w.page.evaluate(() => navigator.clipboard.readText()) === `${url}#r=${key}`, '공유 링크 복사');
      check(!(await w.page.content()).includes(key), '공유 화면에도 키를 적어 놓지 않는다');
      await w.page.getByRole('button', { name: '이 기기에서 나가기' }).click();
      await w.page.getByRole('button', { name: '이 기기에서 지우기' }).click();
      await w.page.getByText('받은 링크로 접속해 주세요').waitFor();
      check(await w.page.evaluate(async (k) => !JSON.stringify(localStorage).includes(k) && !(await indexedDB.databases()).some((d) => d.name.startsWith('alliance-')), key), '나가면 기기에 남지 않는다');
    })(),
    (async () => {
      const w = await open(browser, `${url}#r=abc`);
      await w.page.getByText('링크가 중간에 잘린 것 같아요').waitFor();
      check(!w.hosts.has(EMULATOR), '잘린 링크는 저장소에 묻지도 않는다');
    })(),
    (async () => {
      const gone = await makeRoom(), w = await open(browser, `${url}#r=${gone}`);
      await ready(w.page);
      await removeRoom(gone);
      await w.page.reload();
      await w.page.getByText('이 링크의 자료방을 찾을 수 없어요').waitFor();
      check(!w.problems.join().includes(gone) && !(await w.page.content()).includes(gone), '주인이 방을 지우면 옛 링크는 막히고, 오류에도 키가 없다');
    })(),
    (async () => {
      const w = await open(browser, `${url}?demo`);
      await w.page.getByRole('heading', { name: '지금 챙겨볼 사람' }).waitFor();
      check(await w.page.getByTestId('demo').isVisible() && !w.hosts.has(EMULATOR), '?demo는 언제든 열리고, 저장소에 연결하지 않는다');
      for (const t of ['전체 명단', '작계', '문벌', '자료 관리']) { await tab(w.page, t); check(await w.page.getByText('체험용 가상 자료').isVisible(), `체험 표시: ${t}`); }
      check(w.problems.length === 0, `체험: 콘솔 오류 없음 ${w.problems}`);
    })(),
    (async () => {
      const w = await open(browser, `${url}#setup`);
      check(await w.page.getByText('Realtime Database').first().isVisible(), '설정 도우미가 이름이 비슷한 저장소를 조심하라고 알린다');
      await w.page.getByRole('button', { name: '새 비밀 키 만들기' }).click();
      const made = await w.page.getByTestId('key').innerText(), link = await w.page.getByTestId('link').innerText();
      check(/^[A-Za-z0-9]{40}$/.test(made) && link === `${url}#r=${made}`, '비밀 키와 완성된 공유 링크를 만든다');
      check(w.hosts.size === 1 && !(await w.page.evaluate((k) => JSON.stringify(localStorage).includes(k), made)), '만든 키를 보내거나 저장하지 않는다');
      await makeRoom(made);
      await w.page.goto(link);
      await ready(w.page);
      check(w.problems.length === 0, `만든 링크로 바로 들어간다 ${w.problems}`);
    })(),
  ]);
});
