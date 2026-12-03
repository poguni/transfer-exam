import { describe, expect, it } from 'vitest';
import {
  diffEvents,
  diffUniversity,
  eventInputOf,
  extractJson,
  findExisting,
  mergeEvent,
  newDocuments,
  newUniversityInput,
  normalizeTime,
  parseImport,
  pickColors,
  shortNameOf,
  type ImportEvent,
} from '../../src/lib/importer';
import { UNIV_COLORS } from '../../src/lib/constants';
import type { EventRow, UniversityRow } from '../../src/lib/types';

/** 클로드 AI가 만들 법한 정상 예시 */
const sample = {
  format: 'texam-import',
  version: 1,
  source: { file: '2027 건국대 편입 모집요강.pdf', published: '2026-11-10' },
  universities: [
    {
      name: '건국대학교',
      short_name: '건국',
      department: '경영학과',
      quota: 12,
      exam_types: ['english'],
      stage_type: 'one',
      score_ratio: '1단계 영어 100%',
      exam_format: '영어 40문항 60분',
      apply_agency: 'jinhak',
      application_fee: '65,000원',
      admission_phone: '02-450-0007',
      prohibited_items: '전자기기, 탁상시계',
      events: [
        { event_type: 'apply', start_date: '2026-12-01', end_date: '2026-12-03', end_time: '18:00', source: 'p.3' },
        { event_type: 'exam', start_date: '2026-12-26', check_in_time: '9:30', start_time: '10:00', end_time: '11:00', source: 'p.5' },
        { event_type: 'final_result', start_date: '2027-02-03', start_time: '14:00' },
      ],
      documents: [{ doc_type: 'transcript', submit_method: 'upload' }, { doc_type: '어학 성적표', submit_method: 'mail', mail_basis: 'arrival' }],
      checks: ['고사장은 12/21 발표'],
    },
  ],
};
const json = (o: unknown) => JSON.stringify(o);
const withEvents = (events: unknown[], extra: Record<string, unknown> = {}) =>
  json({ ...sample, universities: [{ ...sample.universities[0], events, ...extra }] });

describe('JSON 꺼내기', () => {
  it('설명 글과 코드 블록이 섞여 있어도 JSON만 읽음', () => {
    const text = `확인용 표입니다.\n| 일정 | 날짜 |\n\n\`\`\`json\n${json(sample)}\n\`\`\`\n확인해 주세요 {끝}`;
    expect((extractJson(text) as { format: string }).format).toBe('texam-import');
  });
  it('코드 블록 없이 JSON만 붙여 넣어도 됨', () => {
    expect((extractJson(`  ${json(sample)}  `) as { version: number }).version).toBe(1);
  });
  it('JSON이 없거나 깨졌으면 알기 쉬운 오류', () => {
    expect(() => extractJson('그냥 글')).toThrow('JSON을 찾지 못했습니다');
    expect(() => extractJson('{"format": "texam-import",}')).toThrow('JSON 형식이 올바르지 않습니다');
  });
});

describe('정상 예시 검사', () => {
  const r = parseImport(json(sample));
  const u = r.data!.universities[0];
  it('경고·오류 없이 읽힘', () => {
    expect(r.issues).toEqual([]);
    expect(r.data!.source).toEqual({ file: '2027 건국대 편입 모집요강.pdf', published: '2026-11-10' });
  });
  it('값 다듬기: 시각 9:30 → 09:30, 전형료 "65,000원" → 65000', () => {
    expect(u.events[1].check_in_time).toBe('09:30');
    expect(u.info.application_fee).toBe(65000);
  });
  it('앱에 없는 서류 종류는 기타 + 이름으로, 우편은 도착 기준 유지', () => {
    expect(u.documents[1]).toMatchObject({ doc_type: 'other', custom_name: '어학 성적표', submit_method: 'mail', mail_basis: 'arrival', status: 'todo' });
  });
  it('새 대학 입력값: 직접 입력하는 값은 비우고, 확인 항목·출처는 메모에', () => {
    const input = newUniversityInput(u, r.data!.source, '#1D4ED8', 30);
    expect(input).toMatchObject({ name: '건국대학교', short_name: '건국', exam_number: null, priority: null, transit: null, buffer_min: 30, quota: 12 });
    expect(input.memo).toBe('[확인 필요]\n- 고사장은 12/21 발표\n모집요강: 2027 건국대 편입 모집요강.pdf (2026-11-10)');
  });
  it('일정 메모에 출처를 붙임', () => {
    expect(eventInputOf(u.events[1], 'u1')).toMatchObject({ university_id: 'u1', memo: '(모집요강 p.5)' });
    expect(eventInputOf(u.events[2], 'u1').memo).toBeNull();
  });
});

describe('양식 오류', () => {
  it('format이 다르면 전부 거부', () => {
    const r = parseImport(json({ ...sample, format: 'other' }));
    expect(r.data).toBeNull();
    expect(r.issues[0].level).toBe('error');
  });
  it('버전이 다르면 경고만', () => {
    const r = parseImport(json({ ...sample, version: 2 }));
    expect(r.data).not.toBeNull();
    expect(r.issues.some((i) => i.level === 'warn' && i.message.includes('버전'))).toBe(true);
  });
  it('이름이나 학과가 없는 대학은 빼고 나머지는 가져옴', () => {
    const r = parseImport(json({ ...sample, universities: [{ name: '동국대학교' }, sample.universities[0]] }));
    expect(r.data!.universities).toHaveLength(1);
    expect(r.issues.filter((i) => i.level === 'error')).toHaveLength(1);
  });
});

describe('일정 검사', () => {
  const parse = (events: unknown[]) => parseImport(withEvents(events));
  it('틀린 날짜·기간 밖·모르는 종류는 그 일정만 뺌', () => {
    const r = parse([
      { event_type: 'exam', start_date: '2026-12-32', start_time: '10:00' },
      { event_type: 'exam', start_date: '2027-03-02', start_time: '10:00' },
      { event_type: 'party', start_date: '2026-12-10' },
      { event_type: 'exam', start_date: '2026-12-26', start_time: '10:00' },
    ]);
    expect(r.data!.universities[0].events).toHaveLength(1);
    expect(r.issues.filter((i) => i.level === 'error')).toHaveLength(3);
  });
  it('자정까지(24:00) → 23:59, 잘못된 시각은 비우고 경고', () => {
    expect(normalizeTime('24:00')).toBe('23:59');
    expect(normalizeTime('17:00:00')).toBe('17:00');
    expect(normalizeTime('오후 2시')).toBeUndefined();
    const r = parse([{ event_type: 'apply', start_date: '2026-12-01', end_date: '2026-12-03', end_time: '24:00', start_time: '25:00' }]);
    expect(r.data!.universities[0].events[0]).toMatchObject({ end_time: '23:59', start_time: null });
    expect(r.issues).toHaveLength(1);
  });
  it('하루 일정의 종료 날짜, 시작보다 이른 종료 날짜는 비움', () => {
    const r = parse([
      { event_type: 'exam', start_date: '2026-12-26', end_date: '2026-12-27', start_time: '10:00' },
      { event_type: 'apply', start_date: '2026-12-05', end_date: '2026-12-01' },
    ]);
    const [exam, apply] = r.data!.universities[0].events;
    expect(exam.end_date).toBeNull();
    expect(apply.end_date).toBeNull();
    expect(r.issues).toHaveLength(2);
  });
  it('시험·면접에 시각이 없거나 순서가 거꾸로면 경고', () => {
    const r = parse([
      { event_type: 'apply', start_date: '2026-12-01', end_date: '2026-12-03' },
      { event_type: 'exam', start_date: '2026-12-26' },
      { event_type: 'interview', start_date: '2027-01-20', check_in_time: '10:30', start_time: '10:00' },
    ]);
    expect(r.issues.map((i) => i.message)).toEqual([
      expect.stringContaining('입실·시작 시각이 없습니다'),
      expect.stringContaining('순서가 맞지 않습니다'),
    ]);
  });
  it('앞뒤 순서: 접수 마감 전 시험, 같은 일정 두 번', () => {
    const r = parse([
      { event_type: 'apply', start_date: '2026-12-01', end_date: '2026-12-10' },
      { event_type: 'exam', start_date: '2026-12-05', start_time: '10:00' },
      { event_type: 'exam', start_date: '2026-12-05', start_time: '10:00' },
    ]);
    const msgs = r.issues.map((i) => i.message).join('\n');
    expect(msgs).toContain('원서 접수 마감보다 필기시험이 앞섭니다');
    expect(msgs).toContain('두 번 들어 있습니다');
  });
  it('대학 정보의 모르는 값은 비우고 경고, 약칭이 없으면 만들어 씀', () => {
    const r = parseImport(withEvents(sample.universities[0].events, { short_name: undefined, stage_type: 'three', exam_types: ['english', 'essay'] }));
    const u = r.data!.universities[0];
    expect(u.short_name).toBe('건국');
    expect(u.info.stage_type).toBeNull();
    expect(u.info.exam_types).toEqual(['english']);
    expect(r.issues).toHaveLength(2);
  });
});

describe('도우미', () => {
  it('약칭 만들기 (최대 4자)', () => {
    expect(shortNameOf('건국대학교')).toBe('건국');
    expect(shortNameOf('서울과학기술대학교')).toBe('서울과학');
    expect(shortNameOf('한국외국어대학')).toBe('한국외국');
  });
  it('아직 안 쓴 색부터 배정', () => {
    expect(pickColors([UNIV_COLORS[0], UNIV_COLORS[1]], 2)).toEqual([UNIV_COLORS[2], UNIV_COLORS[3]]);
    expect(pickColors([...UNIV_COLORS], 1)).toEqual([UNIV_COLORS[0]]);
  });
});

// ---------- 다시 가져오기 ----------
const row = (p: Partial<EventRow> & Pick<EventRow, 'id' | 'event_type' | 'start_date'>): EventRow => ({
  family_id: 'f',
  done: false,
  university_id: 'u1',
  title: null,
  end_date: null,
  check_in_time: null,
  start_time: null,
  end_time: null,
  venue: null,
  map_url: null,
  round_no: null,
  memo: null,
  ...p,
});
const inc = (p: Partial<ImportEvent> & Pick<ImportEvent, 'event_type' | 'start_date'>): ImportEvent => ({
  title: null,
  end_date: null,
  check_in_time: null,
  start_time: null,
  end_time: null,
  venue: null,
  map_url: null,
  round_no: null,
  memo: null,
  source: null,
  ...p,
});

describe('기존 대학과 비교', () => {
  const existingUniv = { name: '건국대학교', department: '경영 학과', quota: 10, exam_types: ['english'], score_ratio: '1단계 영어 100%', exam_number: 'T-1' } as unknown as UniversityRow;
  it('같은 대학·학과 찾기 (공백 무시)', () => {
    expect(findExisting({ name: '건국 대학교', department: '경영학과' }, [existingUniv])).toBe(existingUniv);
    expect(findExisting({ name: '건국대학교', department: '경제학과' }, [existingUniv])).toBeUndefined();
  });
  it('대학 정보는 바뀐 값만, 모집요강에 없는 값(null)은 비교하지 않음', () => {
    const u = parseImport(json(sample)).data!.universities[0];
    const fields = diffUniversity({ ...u, info: { ...u.info, prohibited_items: null } }, existingUniv).map((c) => c.field);
    expect(fields).toContain('quota');
    expect(fields).not.toContain('exam_types');
    expect(fields).not.toContain('score_ratio');
    expect(fields).not.toContain('prohibited_items');
  });

  it('일정 짝짓기: 같음 / 날짜 변경 / 새 일정 / 모집요강에 없음', () => {
    const existing = [
      row({ id: 'a', event_type: 'apply', start_date: '2026-12-01', end_date: '2026-12-03', end_time: '18:00:00' }),
      row({ id: 'b', event_type: 'exam', start_date: '2026-12-26', start_time: '10:00:00', memo: '직접 쓴 메모' }),
      row({ id: 'c', event_type: 'other', start_date: '2026-12-15', title: '설명회' }),
    ];
    const d = diffEvents(
      [
        inc({ event_type: 'apply', start_date: '2026-12-01', end_date: '2026-12-03', end_time: '18:00' }),
        inc({ event_type: 'exam', start_date: '2026-12-27', start_time: '10:00' }),
        inc({ event_type: 'final_result', start_date: '2027-02-03' }),
      ],
      existing,
    );
    expect(d.changes.map((c) => c.kind)).toEqual(['same', 'changed', 'new']);
    const changed = d.changes[1];
    expect(changed.kind === 'changed' && changed.changes).toEqual([{ field: 'start_date', before: '2026-12-26', after: '2026-12-27' }]);
    expect(d.missing.map((e) => e.id)).toEqual(['c']);
  });
  it('같은 종류가 여러 개면 같은 날짜끼리만 짝지음', () => {
    const existing = [row({ id: 'o1', event_type: 'other', start_date: '2026-12-10' }), row({ id: 'o2', event_type: 'other', start_date: '2026-12-20' })];
    const d = diffEvents([inc({ event_type: 'other', start_date: '2026-12-20' }), inc({ event_type: 'other', start_date: '2026-12-22' })], existing);
    expect(d.changes.map((c) => c.kind)).toEqual(['same', 'new']);
    expect(d.missing.map((e) => e.id)).toEqual(['o1']);
  });
  it('반영 값: 모집요강 값으로 덮되 없는 값·메모·차수는 기존 유지', () => {
    const x = row({ id: 'b', event_type: 'exam', start_date: '2026-12-26', check_in_time: '09:30:00', start_time: '10:00:00', venue: '새천년관', memo: '직접 쓴 메모' });
    const m = mergeEvent(inc({ event_type: 'exam', start_date: '2026-12-27', start_time: '10:30' }), x);
    expect(m).toMatchObject({ start_date: '2026-12-27', check_in_time: '09:30:00', start_time: '10:30', venue: '새천년관', memo: '직접 쓴 메모' });
    // 완료 체크는 넣지 않음(저장할 때 기존 값 유지)
    expect(m).not.toHaveProperty('done');
  });
  it('서류: 기존에 없는 것만 추가', () => {
    const docs = parseImport(json(sample)).data!.universities[0].documents;
    expect(newDocuments(docs, [{ doc_type: 'transcript', custom_name: null }]).map((d) => d.custom_name)).toEqual(['어학 성적표']);
    expect(newDocuments(docs, [{ doc_type: 'transcript', custom_name: null }, { doc_type: 'other', custom_name: '어학 성적표' }])).toEqual([]);
  });
});
