import type { Borders, Cell, Fill, Font, Worksheet } from 'exceljs';
import { AGENCY_LABEL, EVENT_TYPES, EXAM_TYPE_LABEL, PRIORITY_LABEL, RESULT_LABEL } from './constants';
import { formatMD, hhmm } from './date';
import { eventName } from './labels';
import { isTimed } from './schedule';
import type { DateStr, EventRow, UniversityRow } from './types';

// 엑셀로 저장: 시트 1 "대학별 정리"(대학 한 줄, 일정은 칸 안에 줄바꿈), 시트 2 "날짜순 일정"(일정 한 줄)
// exceljs는 크므로 저장할 때만 불러옴(buildWorkbook 안의 import)

export const XLSX_FONT = '나눔고딕';
const BODY = 12;
const BIG = 15;
const TITLE = 18;

export interface XlsxOptions {
  today: DateStr;
  /** "지원 안 함" 대학도 넣을지 */
  includeNotApplying: boolean;
}

/** 일정 한 줄 글: "● 필기시험 12/24(목) 입실 09:30 · 10:00~11:00" */
export function eventLine(e: EventRow): string {
  return `${EVENT_TYPES[e.event_type].symbol} ${eventName(e)} ${eventWhen(e)}`.trimEnd() + (e.done ? ' (완료)' : '');
}

/** 날짜와 시각: 기간 일정은 "12/1(화)~12/3(목) 마감 18:00" */
export function eventWhen(e: EventRow): string {
  const date = e.end_date ? `${formatMD(e.start_date)}~${formatMD(e.end_date)}` : formatMD(e.start_date);
  const time = timeText(e);
  return time ? `${date} ${time}` : date;
}

export function timeText(e: EventRow): string {
  const ci = hhmm(e.check_in_time);
  const st = hhmm(e.start_time);
  const et = hhmm(e.end_time);
  if (isTimed(e)) {
    const range = st ? (et ? `${st}~${et}` : st) : '';
    return [ci && `입실 ${ci}`, range].filter(Boolean).join(' · ') || '시각 미정';
  }
  if (et) return st && !e.end_date ? `${st}~${et}` : `마감 ${et}`;
  return st ?? '';
}

/** 날짜순(같은 날은 시험·면접 먼저, 그다음 시각순) */
export function sortEvents(events: readonly EventRow[]): EventRow[] {
  const key = (e: EventRow) => hhmm(e.check_in_time) ?? hhmm(e.start_time) ?? hhmm(e.end_time) ?? '99:99';
  return [...events].sort(
    (a, b) =>
      (a.start_date < b.start_date ? -1 : a.start_date > b.start_date ? 1 : 0) ||
      Number(isTimed(b)) - Number(isTimed(a)) ||
      (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0),
  );
}

function examText(u: UniversityRow): string {
  const types = u.exam_types.map((t) => EXAM_TYPE_LABEL[t]).join(' + ');
  const stage = u.stage_type === 'one' ? '일괄' : u.stage_type === 'two' ? '단계별' : '';
  return [types, stage].filter(Boolean).join(' · ') + (u.score_ratio ? `\n${u.score_ratio}` : '');
}

export interface UnivRow {
  univ: UniversityRow;
  values: { name: string; department: string; agency: string; examNumber: string; paid: string; ticket: string; exam: string; priority: string; result: string; events: string[] };
}

/** 시트 1 데이터: 대학 이름순, 지원 안 함은 맨 아래 */
export function univRows(universities: readonly UniversityRow[], events: readonly EventRow[], opt: XlsxOptions): UnivRow[] {
  return universities
    .filter((u) => opt.includeNotApplying || !u.not_applying)
    .sort((a, b) => Number(a.not_applying) - Number(b.not_applying) || a.name.localeCompare(b.name, 'ko'))
    .map((u) => ({
      univ: u,
      values: {
        name: u.name + (u.not_applying ? '\n(지원 안 함)' : ''),
        department: u.department,
        agency: u.apply_agency ? AGENCY_LABEL[u.apply_agency] : '미입력',
        examNumber: u.exam_number || '미입력',
        paid: (u.fee_paid ? '결제 완료' : '미결제') + (u.application_fee != null ? `\n${u.application_fee.toLocaleString('ko-KR')}원` : ''),
        ticket: u.ticket_printed ? '출력 완료' : '미출력',
        exam: examText(u),
        priority: u.priority ? PRIORITY_LABEL[u.priority] : '-',
        result: RESULT_LABEL[u.result_status] + (u.result_status === 'waitlist' && u.waitlist_no ? ` ${u.waitlist_no}번` : ''),
        events: sortEvents(events.filter((e) => e.university_id === u.id)).map(eventLine),
      },
    }));
}

// ---------- 서식 ----------
const font = (size = BODY, extra: Partial<Font> = {}): Partial<Font> => ({ name: XLSX_FONT, size, ...extra });
const thin = { style: 'thin' as const, color: { argb: 'FFBFBFBF' } };
const BOX: Partial<Borders> = { top: thin, bottom: thin, left: thin, right: thin };
const HEAD_FILL: Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFEFEF' } };
const argb = (hex: string) => 'FF' + hex.replace('#', '').toUpperCase();

/** 글 줄 수 → 행 높이(포인트). 12pt 글 한 줄 약 18pt */
function rowHeight(lines: number, size = BODY): number {
  return Math.max(1, lines) * Math.round(size * 1.5) + 8;
}
const lineCount = (s: string) => s.split('\n').length;

function header(ws: Worksheet, row: number, labels: string[]) {
  const r = ws.getRow(row);
  labels.forEach((l, i) => {
    const c = r.getCell(i + 1);
    c.value = l;
    c.font = font(BODY, { bold: true });
    c.fill = HEAD_FILL;
    c.border = BOX;
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });
  r.height = rowHeight(1);
}

function title(ws: Worksheet, text: string, sub: string, cols: number) {
  ws.mergeCells(1, 1, 1, cols);
  ws.mergeCells(2, 1, 2, cols);
  const t = ws.getCell(1, 1);
  t.value = text;
  t.font = font(TITLE, { bold: true });
  t.alignment = { vertical: 'middle' };
  ws.getRow(1).height = 32;
  const s = ws.getCell(2, 1);
  s.value = sub;
  s.font = font(BODY, { color: { argb: 'FF666666' } });
  ws.getRow(2).height = 22;
}

function body(c: Cell, value: string, size = BODY, extra: Partial<Font> = {}) {
  c.value = value;
  c.font = font(size, extra);
  c.border = BOX;
  c.alignment = { vertical: 'middle', wrapText: true };
}

function pageSetup(ws: Worksheet, headerRow: number) {
  ws.pageSetup = { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: `${headerRow}:${headerRow}`, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } };
  ws.views = [{ state: 'frozen', ySplit: headerRow }];
}

/** 엑셀 파일(.xlsx) 내용 만들기 */
export async function buildWorkbook(universities: readonly UniversityRow[], events: readonly EventRow[], opt: XlsxOptions): Promise<ArrayBuffer> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = '편입 캘린더(TExam Calendar)';
  wb.created = new Date();

  const rows = univRows(universities, events, opt);
  const ids = new Set(rows.map((r) => r.univ.id));
  const evs = sortEvents(events.filter((e) => ids.has(e.university_id)));
  const sub = `저장일 ${opt.today} · 대학 ${rows.length}곳 · 일정 ${evs.length}개`;

  // 시트 1: 대학별 정리
  const s1 = wb.addWorksheet('대학별 정리');
  const cols1: [string, number][] = [
    ['대학', 20], ['학과', 24], ['접수처', 15], ['수험 번호', 16], ['전형료 결제', 14], ['수험표 출력', 14],
    ['전형', 30], ['우선순위', 11], ['결과', 13], ['등록된 일정', 62],
  ];
  s1.columns = cols1.map(([, w]) => ({ width: w }));
  title(s1, '2027학년도 편입 지원 현황', sub, cols1.length);
  header(s1, 4, cols1.map(([l]) => l));
  rows.forEach(({ univ: u, values: v }, i) => {
    const r = s1.getRow(5 + i);
    const cells = [v.name, v.department, v.agency, v.examNumber, v.paid, v.ticket, v.exam, v.priority, v.result, v.events.join('\n') || '등록된 일정 없음'];
    cells.forEach((val, k) => body(r.getCell(k + 1), val));
    const nameCell = r.getCell(1);
    nameCell.font = font(BIG, { bold: true, color: { argb: argb(u.color) } });
    nameCell.border = { ...BOX, left: { style: 'thick', color: { argb: argb(u.color) } } };
    if (!u.fee_paid) r.getCell(5).font = font(BODY, { color: { argb: 'FFC62828' }, bold: true });
    if (u.not_applying) cells.forEach((_, k) => k > 0 && (r.getCell(k + 1).font = font(BODY, { color: { argb: 'FF999999' } })));
    r.height = Math.max(rowHeight(lineCount(v.name), BIG), ...cells.map((c) => rowHeight(lineCount(c))));
  });
  pageSetup(s1, 4);

  // 시트 2: 날짜순 일정
  const s2 = wb.addWorksheet('날짜순 일정');
  const cols2: [string, number][] = [
    ['날짜', 22], ['시각', 26], ['대학', 18], ['학과', 22], ['일정', 22], ['장소·메모', 44], ['완료', 10],
  ];
  s2.columns = cols2.map(([, w]) => ({ width: w }));
  title(s2, '2027학년도 편입 일정 (날짜순)', sub, cols2.length);
  header(s2, 4, cols2.map(([l]) => l));
  const univ = new Map(rows.map((r) => [r.univ.id, r.univ]));
  evs.forEach((e, i) => {
    const u = univ.get(e.university_id)!;
    const r = s2.getRow(5 + i);
    const date = e.end_date ? `${formatMD(e.start_date)}~${formatMD(e.end_date)}` : formatMD(e.start_date);
    const note = [e.venue || (isTimed(e) ? u.venue : null), e.memo].filter(Boolean).join('\n');
    const cells = [date, timeText(e) || '-', u.short_name, u.department, `${EVENT_TYPES[e.event_type].symbol} ${eventName(e)}`, note, e.done ? '✓' : ''];
    cells.forEach((val, k) => body(r.getCell(k + 1), val));
    r.getCell(3).font = font(BIG, { bold: true, color: { argb: argb(u.color) } });
    if (isTimed(e)) r.getCell(5).font = font(BODY, { bold: true });
    r.getCell(7).alignment = { vertical: 'middle', horizontal: 'center' };
    if (e.done) [1, 2, 4, 5, 6].forEach((k) => (r.getCell(k).font = font(BODY, { color: { argb: 'FF999999' } })));
    r.height = Math.max(rowHeight(1, BIG), ...cells.map((c) => rowHeight(lineCount(c))));
  });
  s2.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + evs.length, column: cols2.length } };
  pageSetup(s2, 4);

  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

export function xlsxFileName(today: DateStr): string {
  return `편입일정_${today}.xlsx`;
}
