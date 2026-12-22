/** 주인용 설정 도우미. 여기서 만든 키는 어디에도 보내거나 저장하지 않는다. */
import { useState } from 'preact/hooks';
import rules from '../../firestore.rules?raw';
import { firebaseConfig } from '../firebase-config';
import { copyText } from './common';
import { configured, linkFor, newKey } from './room';

function Copy({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState('');
  return <button type="button" onClick={async () => { setState(await copyText(text) ? '✔ 복사했어요' : '복사하지 못했어요'); setTimeout(() => setState(''), 2500); }}>{state || label}</button>;
}

export function Setup() {
  const [key, setKey] = useState('');
  const base = `https://console.firebase.google.com/project/${firebaseConfig.projectId || '_'}/firestore`;
  const link = (href: string, text: string) => <a href={href} target="_blank" rel="noopener noreferrer">{text}</a>;
  return (
    <main class="setup">
      <h1>사이트 주인용 설정 도우미</h1>
      <p>링크를 받아서 쓰는 분은 이 화면이 필요 없어요. 처음 한 번만 순서대로 하면 돼요.</p>
      <section class="card"><h2>1. Firebase 설정값</h2>
        {configured ? <p>✔ 들어 있어요. 프로젝트: <b>{firebaseConfig.projectId}</b></p>
          : <p>아직 비어 있어서 체험 모드로만 열려요. GitHub의 <code>src/firebase-config.ts</code>에 붙여 넣어 주세요. 순서는 README에 있어요.</p>}</section>
      <section class="card"><h2>2. Firestore Database 만들기</h2>
        <p>{link(base, 'Firebase 콘솔의 Firestore')}를 열고 <b>데이터베이스 만들기</b>를 누르세요. 버전은 <b>Standard</b>, 위치는 <b>asia-northeast3(서울)</b>, 규칙은 <b>프로덕션 모드</b>를 고르세요.</p>
        <p class="notice bad">이름이 비슷한 <b>Realtime Database</b>가 아니에요. 이 사이트는 <b>Firestore Database</b>만 써요. Realtime Database를 만들어 두었다면 그대로 두어도 되고 쓰이지 않아요.</p></section>
      <section class="card"><h2>3. 보안 규칙 붙여 넣기</h2>
        <p>아래 버튼으로 복사한 뒤, Firestore의 {link(`${base}/rules`, '규칙(Rules) 탭')}에 있던 글을 모두 지우고 붙여 넣은 다음 <b>게시</b>를 누르세요.</p><Copy text={rules} label="보안 규칙 복사" /></section>
      <section class="card"><h2>4. 비밀 키로 자료방 만들기</h2>
        {!key ? <button type="button" class="primary" onClick={() => setKey(newKey())}>새 비밀 키 만들기</button> : (
          <>
            <p class="key" data-testid="key">{key}</p>
            <ol>
              <li>Firestore의 {link(base, '데이터(Data) 탭')}에서 <b>컬렉션 시작</b>을 누르고, 컬렉션 ID에 <b>rooms</b>를 넣고 다음을 누르세요. <Copy text="rooms" label="rooms 복사" /></li>
              <li><b>문서 ID</b> 칸에 비밀 키를 붙여 넣으세요(‘자동 ID’를 누르지 마세요). <Copy text={key} label="비밀 키 복사" /></li>
              <li>필드 칸에는 이름 <b>made</b>, 값 <b>yes</b>처럼 아무거나 하나 넣고 <b>저장</b>을 누르세요.</li>
            </ol>
          </>
        )}</section>
      <section class="card"><h2>5. 공유 링크</h2>
        {!key ? <p>4번에서 비밀 키를 만들면 여기에 링크가 나와요.</p> : (
          <>
            <p class="key" data-testid="link">{linkFor(key)}</p>
            <div class="row"><Copy text={linkFor(key)} label="공유 링크 복사" /><a class="button" href={linkFor(key)} target="_blank" rel="noopener noreferrer">새 창에서 열어 확인</a></div>
            <p class="notice bad"><b>지금 링크를 안전한 곳에 적어 두세요.</b> 이 화면을 닫으면 다시 볼 수 없어요. 링크가 열쇠예요. GitHub나 공개 게시판에는 절대로 올리지 마세요.</p>
          </>
        )}</section>
      <p><a href={location.pathname} onClick={(e) => { e.preventDefault(); location.replace(location.pathname); }}>← 사이트로 돌아가기</a></p>
    </main>
  );
}
