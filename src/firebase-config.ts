/**
 * Firebase 웹 설정값. Firebase 콘솔 → 프로젝트 설정 → 내 앱 → SDK 설정에서 복사한 값을 여기에 붙여 넣는다.
 *
 * - 이 값들은 공개되어도 되는 주소 같은 것이다. 자료는 보안 규칙과 공유 링크의 비밀 키가 지킨다.
 * - '서비스 계정 키'(private_key가 들어 있는 JSON 파일)는 절대로 넣지 않는다. 이 사이트에는 필요 없다.
 * - 공유 링크의 비밀 키(# 뒤의 글자)도 이 저장소 어디에도 적지 않는다.
 * - projectId를 빈칸('')으로 두면 가상 자료로 둘러보는 체험 모드로만 동작한다.
 */
export const firebaseConfig = {
  apiKey: 'AIzaSyDFaldsTEsvXqOIb6JybnZ357iGCfHOIcU',
  authDomain: 'sgz-checker.firebaseapp.com',
  projectId: 'sgz-checker',
  storageBucket: 'sgz-checker.firebasestorage.app',
  messagingSenderId: '304410346138',
  appId: '1:304410346138:web:405b796c13691976bbd523',
};
