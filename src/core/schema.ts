/** CSV 열 이름과 내부 이름의 대응. 게임 쪽 열 이름이 바뀌면 여기만 고친다. */
export const NAME = '회원', GUILD = '문벌', STATE = '소속 주', NO_GUILD = '없음';

export type Metric = '공헌' | '전공' | '협공' | '기부';
export const METRICS: Metric[] = ['공헌', '전공', '협공', '기부'];
export const WEEKLY = METRICS.map((m) => `${m}이번 주`);
export const TOTALS = METRICS.map((m) => `${m}총량`);
export const POWER = '세력치';

/** 분석에 쓰는 숫자 열의 순서. 회원 한 명의 숫자는 이 순서로 놓인다. */
export const NUMBERS = [...WEEKLY, ...TOTALS, POWER];
export const WIDTH = NUMBERS.length;
export const weekCol = (m: Metric) => METRICS.indexOf(m);
export const totalCol = (m: Metric) => 4 + METRICS.indexOf(m);
export const POWER_COL = 8;

const RANKS = ['동맹 공헌 랭킹', '본 서버 공헌 랭킹'];
const SCORES = ['공성평점', '토벌평점', '전공평점', '점령평점', '철거평점', '세력평점'];
export const TEXTS = [NAME, STATE, GUILD];
export const INT_COLUMNS = [...RANKS, ...NUMBERS];
export const ALL_COLUMNS = [...TEXTS, ...INT_COLUMNS, ...SCORES];
/** 꼭 있어야 하는 열. 나머지(랭킹·평점·소속 주)는 없어도 받되 알려준다. */
export const REQUIRED = [NAME, GUILD, ...NUMBERS];
