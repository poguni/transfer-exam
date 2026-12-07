import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { buildWorkbook, eventLine, sortEvents, timeText, univRows, XLSX_FONT } from '../../src/lib/xlsx';
import type { EventRow, UniversityRow } from '../../src/lib/types';

const univ = (p: Partial<UniversityRow> & Pick<UniversityRow, 'id' | 'name' | 'short_name'>): UniversityRow =>
  ({
    family_id: 'f', department: '경영학과', color: '#1D4ED8', priority: null, quota: null, competition_rate: null,
    exam_types: ['english'], score_ratio: null, stage_type: null, exam_format: null, apply_agency: 'uway', exam_number: null,
    receipt_number: null, application_fee: 60000, fee_paid: false, ticket_printed: false, admission_phone: null, homepage_url: null,
    guide_url: null, venue: null, map_url: null, transit: null, travel_min: null, buffer_min: 30, prohibited_items: null,
    result_status: 'pending', waitlist_no: null, review_memo: null, memo: null, is_sample: false, not_applying: false,
    created_at: '', ...p,
  }) as UniversityRow;

const ev = (p: Partial<EventRow> & Pick<EventRow, 'id' | 'university_id' | 'event_type' | 'start_date'>): EventRow => ({
  family_id: 'f', title: null, end_date: null, check_in_time: null, start_time: null, end_time: null, venue: null,
  map_url: null, round_no: null, memo: null, done: false, ...p,
});

const U = [
  univ({ id: 'h', name: '한양대학교', short_name: '한양', exam_number: 'H-1', fee_paid: true }),
  univ({ id: 'k', name: '건국대학교', short_name: '건국', exam_types: ['english', 'interview'], stage_type: 'two' }),
  univ({ id: 'x', name: '가천대학교', short_name: '가천', not_applying: true }),
];
const E = [
  ev({ id: '1', university_id: 'k', event_type: 'apply', start_date: '2026-12-01', end_date: '2026-12-03', start_time: '10:00', end_time: '18:00' }),
  ev({ id: '2', university_id: 'k', event_type: 'first_result', start_date: '2027-01-07', start_time: '09:00' }),
  ev({ id: '3', university_id: 'k', event_type: 'exam', start_date: '2027-01-07', check_in_time: '13:30', start_time: '14:00', end_time: '15:00', done: true }),
  ev({ id: '4', university_id: 'h', event_type: 'exam', start_date: '2026-12-27' }),
  ev({ id: '5', university_id: 'x', event_type: 'exam', start_date: '2026-12-20' }),
];
const opt = { today: '2026-12-07', includeNotApplying: false };

describe('엑셀 내용', () => {
  it('일정 글: 기간·시험·시각 미정·완료', () => {
    expect(eventLine(E[0])).toBe('▲ 원서 접수 12/1(화)~12/3(목) 마감 18:00');
    expect(eventLine(E[2])).toBe('● 필기시험 1/7(목) 입실 13:30 · 14:00~15:00 (완료)');
    expect(timeText(E[3])).toBe('시각 미정');
  });
  it('날짜순, 같은 날은 시험이 먼저', () => {
    expect(sortEvents(E).map((e) => e.id)).toEqual(['1', '5', '4', '3', '2']);
  });
  it('대학 이름순, 지원 안 함은 기본으로 빼고 넣으면 맨 아래', () => {
    expect(univRows(U, E, opt).map((r) => r.univ.short_name)).toEqual(['건국', '한양']);
    expect(univRows(U, E, { ...opt, includeNotApplying: true }).map((r) => r.univ.short_name)).toEqual(['건국', '한양', '가천']);
    const k = univRows(U, E, opt)[0].values;
    expect(k.events).toHaveLength(3);
    expect(k.exam).toBe('영어 + 면접 · 단계별');
    expect(k.paid).toBe('미결제\n60,000원');
  });
});

describe('엑셀 파일', () => {
  it('시트 2개, 나눔고딕, 본문 12pt·대학 15pt·제목 18pt, 넓은 열', async () => {
    const buf = await buildWorkbook(U, E, opt);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['대학별 정리', '날짜순 일정']);

    const s1 = wb.getWorksheet('대학별 정리')!;
    expect(s1.getCell('A1').font).toMatchObject({ name: XLSX_FONT, size: 18, bold: true });
    expect(s1.getRow(4).values).toEqual([, '대학', '학과', '접수처', '수험 번호', '전형료 결제', '수험표 출력', '전형', '우선순위', '결과', '등록된 일정']);
    expect(s1.getCell('A5').value).toBe('건국대학교');
    expect(s1.getCell('A5').font).toMatchObject({ name: XLSX_FONT, size: 15, bold: true });
    expect(s1.getCell('B5').font).toMatchObject({ name: XLSX_FONT, size: 12 });
    expect(String(s1.getCell('J5').value).split('\n')).toHaveLength(3);
    expect(s1.getRow(5).height).toBeGreaterThanOrEqual(3 * 18);
    expect(s1.getCell('A7').value).toBeNull(); // 지원 안 함(가천)은 빠짐
    for (let c = 1; c <= 10; c++) expect(s1.getColumn(c).width).toBeGreaterThanOrEqual(11);
    expect(s1.getColumn(10).width).toBeGreaterThanOrEqual(60);

    const s2 = wb.getWorksheet('날짜순 일정')!;
    expect(s2.getCell('C5').value).toBe('건국');
    expect(s2.getCell('C5').font).toMatchObject({ name: XLSX_FONT, size: 15 });
    expect([5, 6, 7, 8].map((r) => s2.getCell(`E${r}`).value)).toEqual(['▲ 원서 접수', '● 필기시험', '● 필기시험', '○ 1단계 발표']);
    expect(s2.getCell('G7').value).toBe('✓');
    for (let c = 1; c <= 7; c++) expect(s2.getColumn(c).width).toBeGreaterThanOrEqual(10);
  });
});
