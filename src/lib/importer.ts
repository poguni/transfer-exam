import { EVENT_TYPES, PERIOD_END, PERIOD_START, UNIV_COLORS } from './constants';
import { hhmm, isInPeriod, toMinutes } from './date';
import type { DocInput, EventInput, UniversityInput } from './db';
import type { DocType, EventRow, EventType, ExamType, UniversityRow } from './types';

// 모집요강 가져오기: 클로드 AI가 만든 JSON("texam-import" 양식)을 검사하고 앱 입력값으로 바꿉니다.
// 화면과 DB는 모르는 순수 함수만 둡니다(단위 테스트 대상).

export const IMPORT_FORMAT = 'texam-import';
export const IMPORT_VERSION = 1;

/** 모집요강에서 가져오는 대학 항목. 수험 번호·지망·교통처럼 직접 입력하는 값은 넣지 않음 */
export const IMPORT_UNIV_FIELDS = [
  'quota',
  'exam_types',
  'score_ratio',
  'stage_type',
  'exam_format',
  'apply_agency',
  'application_fee',
  'admission_phone',
  'homepage_url',
  'guide_url',
  'prohibited_items',
] as const;
export type ImportUnivField = (typeof IMPORT_UNIV_FIELDS)[number];

export const IMPORT_UNIV_LABEL: Record<ImportUnivField, string> = {
  quota: '모집 인원',
  exam_types: '전형 요소',
  score_ratio: '반영 비율',
  stage_type: '단계',
  exam_format: '시험 형식',
  apply_agency: '접수 대행',
  application_fee: '전형료',
  admission_phone: '입학처 전화',
  homepage_url: '입학처 홈페이지',
  guide_url: '모집요강 링크',
  prohibited_items: '반입 금지 물품',
};

/** 일정 비교에 쓰는 항목(메모는 직접 고칠 수 있어 비교하지 않음) */
const EVENT_FIELDS = ['title', 'start_date', 'end_date', 'check_in_time', 'start_time', 'end_time', 'venue'] as const;
type EventField = (typeof EVENT_FIELDS)[number];

export interface ImportEvent extends Omit<EventInput, 'university_id'> {
  /** 모집요강 쪽수 등 근거. 등록할 때 메모에 붙임 */
  source: string | null;
}

export interface ImportUniversity {
  name: string;
  short_name: string;
  department: string;
  info: Pick<UniversityInput, ImportUnivField>;
  events: ImportEvent[];
  documents: DocInput[];
  /** 추후 공지·해석이 애매한 항목 (등록 후 확인할 목록) */
  checks: string[];
}

export interface ImportData {
  source: { file: string | null; published: string | null };
  universities: ImportUniversity[];
}

/** error: 그 항목은 빼고 가져옴. warn: 가져오되 확인 필요 */
export interface Issue {
  level: 'error' | 'warn';
  where: string;
  message: string;
}

export interface ParseResult {
  data: ImportData | null;
  issues: Issue[];
}

// ---------- 글에서 JSON 꺼내기 ----------

/** 클로드 AI 답변 전체를 붙여 넣어도 되게, 코드 블록이나 처음 '{' ~ 마지막 '}'만 꺼내 읽음 */
export function extractJson(text: string): unknown {
  const fenced = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1]).find((s) => s.trim().startsWith('{'));
  const body = fenced ?? text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  if (!body.trim()) throw new Error('붙여 넣은 글에서 JSON을 찾지 못했습니다.');
  try {
    return JSON.parse(body);
  } catch (e) {
    throw new Error(`JSON 형식이 올바르지 않습니다: ${(e as Error).message}`);
  }
}

// ---------- 값 다듬기 ----------

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

function int(v: unknown): number | null | undefined {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[,\s원명]/g, ''));
  return Number.isInteger(n) && n >= 0 ? n : undefined; // undefined = 잘못된 값
}

function validDate(v: unknown): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
}

/** 'H:MM', 'HH:MM', 'HH:MM:SS' → 'HH:MM'. '24:00'(자정까지)은 '23:59'. 잘못되면 undefined */
export function normalizeTime(v: unknown): string | null | undefined {
  if (v === null || v === undefined || v === '') return null;
  const m = typeof v === 'string' ? v.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/) : null;
  if (!m) return undefined;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h === 24 && min === 0) return '23:59';
  if (h > 23 || min > 59) return undefined;
  return `${String(h).padStart(2, '0')}:${m[2]}`;
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[]): T | null | undefined {
  if (v === null || v === undefined || v === '') return null;
  return allowed.includes(v as T) ? (v as T) : undefined;
}

/** '건국대학교' → '건국'. DB 약칭은 1~4자 */
export function shortNameOf(name: string): string {
  const s = name.replace(/\s/g, '').replace(/(대학교|대학)$/, '');
  return (s || name).slice(0, 4);
}

// ---------- 검사 ----------

const EVENT_TYPE_KEYS = Object.keys(EVENT_TYPES) as EventType[];
const DOC_TYPES: DocType[] = ['study_plan', 'self_intro', 'transcript', 'completion_cert', 'other'];
const EXAM_TYPES: ExamType[] = ['english', 'interview', 'document'];

/** 붙여 넣은 글 → 검사 결과. 오류가 난 일정·대학은 빼고, 나머지는 가져올 수 있게 돌려줌 */
export function parseImport(text: string): ParseResult {
  const issues: Issue[] = [];
  let raw: unknown;
  try {
    raw = extractJson(text);
  } catch (e) {
    return { data: null, issues: [{ level: 'error', where: '전체', message: (e as Error).message }] };
  }
  const root = (raw ?? {}) as Record<string, unknown>;
  if (root.format !== IMPORT_FORMAT)
    return { data: null, issues: [{ level: 'error', where: '전체', message: `"format": "${IMPORT_FORMAT}" 양식이 아닙니다.` }] };
  if (root.version !== IMPORT_VERSION)
    issues.push({ level: 'warn', where: '전체', message: `양식 버전이 ${String(root.version)}입니다(앱은 ${IMPORT_VERSION}). 프롬프트를 앱에서 다시 복사해 주세요.` });
  if (!Array.isArray(root.universities) || root.universities.length === 0)
    return { data: null, issues: [...issues, { level: 'error', where: '전체', message: '"universities" 목록이 비어 있습니다.' }] };

  const src = (root.source ?? {}) as Record<string, unknown>;
  const universities: ImportUniversity[] = [];
  root.universities.forEach((u, i) => {
    const parsed = parseUniversity((u ?? {}) as Record<string, unknown>, i, issues);
    if (parsed) universities.push(parsed);
  });

  return {
    data: universities.length ? { source: { file: str(src.file), published: validDate(src.published) }, universities } : null,
    issues,
  };
}

function parseUniversity(u: Record<string, unknown>, i: number, issues: Issue[]): ImportUniversity | null {
  const name = str(u.name);
  const department = str(u.department);
  if (!name || !department) {
    issues.push({ level: 'error', where: `대학 ${i + 1}`, message: '대학 이름(name)과 학과(department)가 모두 있어야 합니다. 이 대학은 빼고 가져옵니다.' });
    return null;
  }
  const where = `${name} ${department}`;
  const warn = (message: string, w = where) => issues.push({ level: 'warn', where: w, message });

  let short = str(u.short_name);
  if (!short) short = shortNameOf(name);
  else if (short.length > 4) {
    warn(`약칭 "${short}"이 4자를 넘어 "${short.slice(0, 4)}"로 줄였습니다.`);
    short = short.slice(0, 4);
  }

  // 대학 정보: 잘못된 값은 비우고 경고
  const checkEnum = <T extends string>(key: string, label: string, allowed: readonly T[]): T | null => {
    const v = oneOf(u[key], allowed);
    if (v === undefined) warn(`${label} 값 "${String(u[key])}"을 알 수 없어 비웠습니다.`);
    return v ?? null;
  };
  const checkInt = (key: string, label: string): number | null => {
    const v = int(u[key]);
    if (v === undefined) warn(`${label} 값 "${String(u[key])}"이 숫자가 아니라 비웠습니다.`);
    return v ?? null;
  };
  let examTypes: ExamType[] = ['english'];
  if (Array.isArray(u.exam_types)) {
    const bad = u.exam_types.filter((t) => !EXAM_TYPES.includes(t as ExamType));
    if (bad.length) warn(`전형 요소 ${bad.map(String).join(', ')}은(는) 앱에 없어 뺐습니다.`);
    const ok = u.exam_types.filter((t): t is ExamType => EXAM_TYPES.includes(t as ExamType));
    if (ok.length) examTypes = [...new Set(ok)];
  } else if (u.exam_types !== undefined && u.exam_types !== null) warn('전형 요소(exam_types)가 목록이 아니라 "영어"로 두었습니다.');

  const info: ImportUniversity['info'] = {
    quota: checkInt('quota', '모집 인원'),
    exam_types: examTypes,
    score_ratio: str(u.score_ratio),
    stage_type: checkEnum('stage_type', '단계', ['one', 'two'] as const),
    exam_format: str(u.exam_format),
    apply_agency: checkEnum('apply_agency', '접수 대행', ['jinhak', 'uway', 'school'] as const),
    application_fee: checkInt('application_fee', '전형료'),
    admission_phone: str(u.admission_phone),
    homepage_url: str(u.homepage_url),
    guide_url: str(u.guide_url),
    prohibited_items: str(u.prohibited_items),
  };

  const events: ImportEvent[] = [];
  (Array.isArray(u.events) ? u.events : []).forEach((e, j) => {
    const ev = parseEvent((e ?? {}) as Record<string, unknown>, `${where} · 일정 ${j + 1}`, issues);
    if (ev) events.push(ev);
  });
  if (!events.length) warn('가져올 일정이 없습니다.');
  checkOrder(events, where, issues);

  const documents: DocInput[] = [];
  (Array.isArray(u.documents) ? u.documents : []).forEach((d, j) => {
    const doc = parseDoc((d ?? {}) as Record<string, unknown>, `${where} · 서류 ${j + 1}`, issues);
    if (doc) documents.push(doc);
  });

  const checks = (Array.isArray(u.checks) ? u.checks : []).map(str).filter((s): s is string => !!s);
  return { name, short_name: short, department, info, events, documents, checks };
}

function parseEvent(e: Record<string, unknown>, where: string, issues: Issue[]): ImportEvent | null {
  const error = (message: string) => {
    issues.push({ level: 'error', where, message: `${message} 이 일정은 빼고 가져옵니다.` });
    return null;
  };
  const warn = (message: string) => issues.push({ level: 'warn', where, message });

  const type = oneOf(e.event_type, EVENT_TYPE_KEYS);
  if (!type) return error(`일정 종류 "${String(e.event_type)}"을 알 수 없습니다.`);
  const label = EVENT_TYPES[type].label;
  const start = validDate(e.start_date);
  if (!start) return error(`${label}: 날짜 "${String(e.start_date ?? '')}"가 YYYY-MM-DD 형식이 아닙니다.`);
  if (!isInPeriod(start)) return error(`${label} ${start}: 달력 기간(${PERIOD_START} ~ ${PERIOD_END}) 밖입니다.`);

  let end = e.end_date === null || e.end_date === undefined || e.end_date === '' ? null : validDate(e.end_date);
  if (end === null && e.end_date) warn(`${label}: 종료 날짜 "${String(e.end_date)}"가 형식에 맞지 않아 비웠습니다.`);
  if (end && (end < start || !isInPeriod(end))) {
    warn(`${label}: 종료 날짜 ${end}가 시작 날짜보다 앞서거나 기간 밖이라 비웠습니다.`);
    end = null;
  }
  if (end === start) end = null;
  if (end && !EVENT_TYPES[type].period) {
    warn(`${label}은(는) 하루 일정이라 종료 날짜 ${end}를 비웠습니다.`);
    end = null;
  }

  const time = (key: string, name: string): string | null => {
    const t = normalizeTime(e[key]);
    if (t === undefined) warn(`${label}: ${name} "${String(e[key])}"이 HH:MM 형식이 아니라 비웠습니다.`);
    return t ?? null;
  };
  const checkIn = time('check_in_time', '입실 시각');
  const startT = time('start_time', '시작 시각');
  const endT = time('end_time', '종료 시각');

  if (EVENT_TYPES[type].timed) {
    if (!checkIn && !startT) warn(`${label} ${start}: 입실·시작 시각이 없습니다. 겹침 검사를 할 수 없습니다.`);
    const order = [checkIn, startT, !end ? endT : null].map(toMinutes).filter((m): m is number => m !== null);
    if (order.some((m, k) => k > 0 && m < order[k - 1])) warn(`${label} ${start}: 입실 → 시작 → 종료 시각 순서가 맞지 않습니다.`);
  }

  const round = int(e.round_no);
  if (round === undefined) warn(`${label}: 차수 "${String(e.round_no)}"가 숫자가 아니라 비웠습니다.`);

  return {
    event_type: type,
    title: str(e.title),
    start_date: start,
    end_date: end,
    check_in_time: checkIn,
    start_time: startT,
    end_time: endT,
    venue: str(e.venue),
    map_url: null,
    round_no: round ?? null,
    memo: str(e.memo),
    source: str(e.source),
  };
}

/** 앞뒤 순서 검사: 접수 마감 전 시험, 최종 발표 뒤 1단계 발표 등 */
function checkOrder(events: ImportEvent[], where: string, issues: Issue[]) {
  const first = (t: EventType) => events.filter((e) => e.event_type === t).map((e) => e.start_date).sort()[0];
  const lastEnd = (t: EventType) => events.filter((e) => e.event_type === t).map((e) => e.end_date ?? e.start_date).sort().at(-1);
  const pairs: [string | undefined, string | undefined, string][] = [
    [lastEnd('apply'), first('exam'), '원서 접수 마감보다 필기시험이 앞섭니다.'],
    [lastEnd('apply'), first('interview'), '원서 접수 마감보다 면접이 앞섭니다.'],
    [first('first_result'), first('final_result'), '최종 발표가 1단계 발표보다 앞섭니다.'],
    [first('exam'), first('first_result'), '1단계 발표가 필기시험보다 앞섭니다.'],
  ];
  for (const [before, after, message] of pairs)
    if (before && after && after < before) issues.push({ level: 'warn', where, message });

  const seen = new Set<string>();
  for (const e of events) {
    const k = `${e.event_type}|${e.start_date}|${e.round_no ?? ''}`;
    if (seen.has(k)) issues.push({ level: 'warn', where, message: `${EVENT_TYPES[e.event_type].label} ${e.start_date} 일정이 두 번 들어 있습니다.` });
    seen.add(k);
  }
}

function parseDoc(d: Record<string, unknown>, where: string, issues: Issue[]): DocInput | null {
  let type = oneOf(d.doc_type, DOC_TYPES);
  let custom = str(d.custom_name);
  if (!type) {
    if (!d.doc_type && !custom) return null;
    // 앱에 없는 서류 종류는 '기타'로 받고 이름을 남김
    custom = custom ?? String(d.doc_type);
    type = 'other';
  }
  if (type === 'other' && !custom) {
    issues.push({ level: 'warn', where, message: '기타 서류에 이름(custom_name)이 없습니다.' });
  }
  const method = oneOf(d.submit_method, ['upload', 'mail', 'visit'] as const) ?? null;
  return {
    doc_type: type,
    custom_name: type === 'other' ? custom : null,
    status: 'todo',
    submit_method: method,
    mail_basis: method === 'mail' ? (oneOf(d.mail_basis, ['postmark', 'arrival'] as const) ?? null) : null,
    original_required: d.original_required === true,
    memo: str(d.memo),
  };
}

// ---------- 앱 입력값으로 바꾸기 ----------

/** 출처를 메모에 붙임: "메모 (모집요강 p.5)" */
export function eventInputOf(e: ImportEvent, universityId: string): EventInput {
  const { source, ...rest } = e;
  const memo = [rest.memo, source && `(모집요강 ${source})`].filter(Boolean).join(' ') || null;
  return { ...rest, memo, university_id: universityId };
}

/** 대학 메모: 확인할 항목과 출처 파일 */
export function importMemo(u: ImportUniversity, source: ImportData['source']): string | null {
  const lines = u.checks.map((c) => `- ${c}`);
  const from = source.file ? `모집요강: ${source.file}${source.published ? ` (${source.published})` : ''}` : null;
  return [lines.length ? `[확인 필요]\n${lines.join('\n')}` : null, from].filter(Boolean).join('\n') || null;
}

/** 새 대학 입력값. 직접 입력하는 값(수험 번호·지망·교통 등)은 비워 둠 */
export function newUniversityInput(u: ImportUniversity, source: ImportData['source'], color: string, bufferMin: number): UniversityInput {
  return {
    name: u.name,
    short_name: u.short_name,
    department: u.department,
    color,
    priority: null,
    exam_number: null,
    venue: null,
    transit: null,
    travel_min: null,
    buffer_min: bufferMin,
    competition_rate: null,
    receipt_number: null,
    fee_paid: false,
    ticket_printed: false,
    map_url: null,
    result_status: 'pending',
    waitlist_no: null,
    review_memo: null,
    memo: importMemo(u, source),
    ...u.info,
  };
}

/** 아직 안 쓴 색부터 배정 (12색을 다 쓰면 처음부터) */
export function pickColors(used: string[], n: number): string[] {
  const free = UNIV_COLORS.filter((c) => !used.includes(c));
  const pool = [...free, ...UNIV_COLORS];
  return Array.from({ length: n }, (_, i) => pool[i % pool.length]);
}

// ---------- 기존 대학과 비교 (다시 가져오기) ----------

const norm = (s: string) => s.replace(/\s/g, '').toLowerCase();

/** 같은 대학·학과(공백 무시)를 찾음 */
export function findExisting(u: Pick<ImportUniversity, 'name' | 'department'>, universities: UniversityRow[]): UniversityRow | undefined {
  return universities.find((x) => norm(x.name) === norm(u.name) && norm(x.department) === norm(u.department));
}

export interface FieldChange<F extends string> {
  field: F;
  before: unknown;
  after: unknown;
}

/** 대학 정보 중 바뀐 것. 모집요강에 없는 값(null)은 기존 값을 지우지 않음 */
export function diffUniversity(u: ImportUniversity, existing: UniversityRow): FieldChange<ImportUnivField>[] {
  const out: FieldChange<ImportUnivField>[] = [];
  for (const f of IMPORT_UNIV_FIELDS) {
    const after = u.info[f];
    const before = existing[f];
    if (after === null || after === undefined) continue;
    const same = Array.isArray(after) ? JSON.stringify([...after].sort()) === JSON.stringify([...((before as string[]) ?? [])].sort()) : after === before;
    if (!same) out.push({ field: f, before, after });
  }
  return out;
}

export type EventChange =
  | { kind: 'new'; incoming: ImportEvent }
  | { kind: 'changed'; incoming: ImportEvent; existing: EventRow; changes: FieldChange<EventField>[] }
  | { kind: 'same'; incoming: ImportEvent; existing: EventRow };

export interface EventDiff {
  changes: EventChange[];
  /** 앱에는 있는데 모집요강에는 없는 일정(저절로 지우지 않음) */
  missing: EventRow[];
}

const eventKey = (e: { event_type: EventType; round_no: number | null }) => `${e.event_type}|${e.round_no ?? ''}`;
const cmp = (f: EventField, v: string | null | undefined) => (f.endsWith('_time') ? hhmm(v) : (v ?? null));

/**
 * 일정 짝짓기: 같은 종류·차수끼리. 양쪽에 하나씩이면 날짜가 달라도 같은 일정(날짜 변경)으로 보고,
 * 여러 개면 같은 날짜끼리만 짝지음. 짝이 없으면 새 일정 / 모집요강에 없음.
 */
export function diffEvents(incoming: ImportEvent[], existing: EventRow[]): EventDiff {
  const pairs = new Map<ImportEvent, EventRow>();
  const keys = new Set([...incoming, ...existing].map(eventKey));
  for (const k of keys) {
    const inc = incoming.filter((e) => eventKey(e) === k);
    const ex = existing.filter((e) => eventKey(e) === k);
    if (inc.length === 1 && ex.length === 1) {
      pairs.set(inc[0], ex[0]);
      continue;
    }
    const left = [...ex];
    for (const e of inc) {
      const idx = left.findIndex((x) => x.start_date === e.start_date);
      if (idx >= 0) pairs.set(e, left.splice(idx, 1)[0]);
    }
  }
  const matched = new Set(pairs.values());
  const changes: EventChange[] = incoming.map((e) => {
    const x = pairs.get(e);
    if (!x) return { kind: 'new', incoming: e };
    const fieldChanges = EVENT_FIELDS.filter((f) => e[f] !== null && cmp(f, e[f]) !== cmp(f, x[f])).map((f) => ({
      field: f,
      before: cmp(f, x[f]),
      after: cmp(f, e[f]),
    }));
    // 기간 일정이 하루 일정으로 바뀐 경우(종료 날짜가 사라짐)도 변경으로 봄
    if (e.end_date === null && x.end_date && e.start_date !== x.end_date) fieldChanges.push({ field: 'end_date', before: x.end_date, after: null });
    return fieldChanges.length ? { kind: 'changed', incoming: e, existing: x, changes: fieldChanges } : { kind: 'same', incoming: e, existing: x };
  });
  return { changes, missing: existing.filter((x) => !matched.has(x)) };
}

/** 바뀐 일정에 반영할 값: 모집요강 값으로 덮되, 모집요강에 없는 값(null)은 기존 값 유지. 메모는 그대로 */
export function mergeEvent(incoming: ImportEvent, existing: EventRow): EventInput {
  const pick = <K extends EventField>(f: K) => (incoming[f] ?? existing[f]) as EventInput[K];
  return {
    university_id: existing.university_id,
    event_type: existing.event_type,
    title: pick('title'),
    start_date: incoming.start_date,
    end_date: incoming.end_date,
    check_in_time: pick('check_in_time'),
    start_time: pick('start_time'),
    end_time: pick('end_time'),
    venue: pick('venue'),
    map_url: existing.map_url,
    round_no: existing.round_no,
    memo: existing.memo,
  };
}

/** 기존 대학에 없는 서류만 (종류, 기타는 이름까지 같으면 같은 서류) */
export function newDocuments(docs: DocInput[], existing: { doc_type: DocType; custom_name: string | null }[]): DocInput[] {
  const has = (d: DocInput) => existing.some((x) => x.doc_type === d.doc_type && (d.doc_type !== 'other' || norm(x.custom_name ?? '') === norm(d.custom_name ?? '')));
  return docs.filter((d) => !has(d));
}
