import { useMemo, useState, type ChangeEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { useFamily } from '../app/state';
import { AGENCY_LABEL, DOC_TYPE_LABEL, EVENT_TYPES, EXAM_TYPE_LABEL, SUBMIT_METHOD_LABEL } from '../lib/constants';
import { formatMD, hhmm } from '../lib/date';
import { copyText } from '../lib/browser';
import { applyImport, type DocInput, type ImportPlan } from '../lib/db';
import { IMPORT_PROMPT, IMPORT_REQUEST_TEMPLATE } from '../lib/importPrompt';
import {
  diffEvents,
  diffUniversity,
  eventInputOf,
  findExisting,
  IMPORT_UNIV_LABEL,
  importMemo,
  mergeEvent,
  newDocuments,
  newUniversityInput,
  parseImport,
  pickColors,
  type EventChange,
  type FieldChange,
  type ImportData,
  type ImportEvent,
  type ImportUnivField,
  type ImportUniversity,
} from '../lib/importer';
import { eventName } from '../lib/labels';
import { findOverlaps } from '../lib/overlap';
import type { CalEvent, UniversityRow } from '../lib/types';
import { Icon } from '../ui/Icon';
import { useToast } from '../ui/toast';

/** 미리보기 한 대학: 새 대학이거나, 같은 대학·학과가 이미 있으면 바뀐 것만 */
interface Preview {
  key: string;
  u: ImportUniversity;
  existing: UniversityRow | null;
  color: string;
  events: EventChange[];
  missing: CalEvent[];
  fields: FieldChange<ImportUnivField>[];
  docs: DocInput[];
}

/** 모집요강 가져오기 — 클로드 AI가 만든 JSON을 검사·미리보기한 뒤 고른 항목만 등록 */
export function ImportPage() {
  const f = useFamily();
  const toast = useToast();
  const nav = useNavigate();
  const [text, setText] = useState('');
  /** 체크를 해제한 항목 (기본은 모두 선택) */
  const [off, setOff] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const result = useMemo(() => (text.trim() ? parseImport(text) : null), [text]);
  const data = result?.data ?? null;

  const previews = useMemo<Preview[]>(() => {
    if (!data) return [];
    const nNew = data.universities.filter((u) => !findExisting(u, f.universities)).length;
    const colors = pickColors(f.universities.map((u) => u.color), nNew);
    let c = 0;
    return data.universities.map((u, i) => {
      const existing = findExisting(u, f.universities) ?? null;
      if (!existing)
        return { key: `u${i}`, u, existing, color: colors[c++], events: u.events.map((e) => ({ kind: 'new', incoming: e }) as EventChange), missing: [], fields: [], docs: u.documents };
      const d = diffEvents(u.events, f.events.filter((e) => e.university_id === existing.id));
      const docs = newDocuments(u.documents, f.documents.filter((x) => x.university_id === existing.id));
      return { key: `u${i}`, u, existing, color: existing.color, events: d.changes, missing: d.missing, fields: diffUniversity(u, existing), docs };
    });
  }, [data, f.universities, f.events, f.documents]);

  const on = (k: string) => !off.has(k);
  const toggle = (k: string) =>
    setOff((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  // 겹침: 기존 일정(바꿀 것은 바뀐 값으로) + 고른 새 일정
  const overlapOf = useMemo(() => {
    type Tagged = CalEvent & { tag?: string };
    const replaced = new Map<string, Tagged>();
    const extra: Tagged[] = [];
    for (const p of previews) {
      if (!on(p.key)) continue;
      const uid = p.existing?.id ?? p.key;
      p.events.forEach((c, j) => {
        const k = `${p.key}:e${j}`;
        if (c.kind === 'same' || !on(k)) return;
        if (c.kind === 'changed') replaced.set(c.existing.id, { ...mergeEvent(c.incoming, c.existing), id: c.existing.id, tag: k });
        else extra.push({ ...eventInputOf(c.incoming, uid), id: k, tag: k });
      });
    }
    const all: Tagged[] = [...f.events.map((e) => replaced.get(e.id) ?? e), ...extra];
    const name = (e: CalEvent) => f.univ.get(e.university_id)?.short_name ?? previews.find((p) => p.key === e.university_id)?.u.short_name ?? '';
    const m = new Map<string, { level: 'conflict' | 'warn'; with: string }[]>();
    for (const o of findOverlaps(all, f.family.settings)) {
      if (o.level === 'info' || o.a.university_id === o.b.university_id) continue;
      for (const [x, y] of [[o.a, o.b], [o.b, o.a]] as const)
        if (x.tag) m.set(x.tag, [...(m.get(x.tag) ?? []), { level: o.level, with: `${name(y)} ${eventName(y)}` }]);
    }
    return m;
  }, [previews, off, f.events, f.univ, f.family.settings]);

  /** 체크한 항목으로 등록 계획 만들기 */
  function plans(): ImportPlan[] {
    const out: ImportPlan[] = [];
    for (const p of previews) {
      if (!on(p.key)) continue;
      const pick = <T,>(list: T[], prefix: string, ok: (x: T) => boolean = () => true) => list.filter((x, j) => ok(x) && on(`${p.key}:${prefix}${j}`));
      const docs = pick(p.docs, 'd');
      const newEvents = p.events
        .map((c, j) => [c, j] as const)
        .filter(([c, j]) => c.kind === 'new' && on(`${p.key}:e${j}`))
        .map(([c]) => {
          const { university_id: _, ...rest } = eventInputOf(c.incoming, '');
          return rest;
        });
      if (!p.existing) {
        out.push({ kind: 'new', univ: newUniversityInput(p.u, data!.source, p.color, f.family.settings.default_buffer_min), docs, events: newEvents });
        continue;
      }
      const patch: Record<string, unknown> = {};
      p.fields.forEach((c) => on(`${p.key}:f:${c.field}`) && (patch[c.field] = c.after));
      const memo = importMemo(p.u, data!.source);
      if (memo && p.u.checks.length && on(`${p.key}:memo`)) patch.memo = [p.existing.memo, memo].filter(Boolean).join('\n\n');
      const updates = p.events
        .map((c, j) => [c, j] as const)
        .filter(([c, j]) => c.kind === 'changed' && on(`${p.key}:e${j}`))
        .map(([c]) => {
          const ch = c as Extract<EventChange, { kind: 'changed' }>;
          return { id: ch.existing.id, input: mergeEvent(ch.incoming, ch.existing) };
        });
      if (Object.keys(patch).length || docs.length || newEvents.length || updates.length)
        out.push({ kind: 'update', id: p.existing.id, patch, docs, events: newEvents, updates });
    }
    return out;
  }
  const planned = useMemo(plans, [previews, off, data, f.family.settings.default_buffer_min]);
  const count = planned.reduce((s, p) => s + p.events.length + (p.kind === 'update' ? p.updates.length : 0), 0);

  async function submit() {
    setBusy(true);
    try {
      const r = await applyImport(f.family.id, planned);
      await f.refresh();
      const parts = [r.created && `새 대학 ${r.created}곳`, r.added && `일정 ${r.added}개 추가`, r.updated && `일정 ${r.updated}개 변경`].filter(Boolean);
      toast(parts.length ? `반영했습니다: ${parts.join(', ')}` : '대학 정보를 반영했습니다');
      nav('/univs');
    } catch (e) {
      toast(`등록하지 못했습니다: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  async function pickFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setOff(new Set());
    setText(await file.text());
  }

  async function copy(what: 'prompt' | 'request') {
    const ok = await copyText(what === 'prompt' ? IMPORT_PROMPT : IMPORT_REQUEST_TEMPLATE);
    toast(ok ? (what === 'prompt' ? '프롬프트를 복사했습니다' : '질문 양식을 복사했습니다') : '복사하지 못했습니다');
  }

  const errors = result?.issues.filter((i) => i.level === 'error') ?? [];
  const warns = result?.issues.filter((i) => i.level === 'warn') ?? [];

  return (
    <>
      <header className="topbar">
        <Link className="icon-btn" to="/univs" aria-label="지원 현황으로">
          <Icon name="back" />
        </Link>
        <h1>모집요강 가져오기</h1>
        <span className="sub">클로드 AI가 모집요강 PDF에서 뽑은 JSON을 붙여 넣으면, 확인한 뒤 달력에 등록합니다</span>
        <span className="sp" />
        <button className="btn pri" onClick={submit} disabled={busy || planned.length === 0}>
          <Icon name="plus" size={18} />
          등록
          {planned.length > 0 && <span className="bl">(대학 {planned.length}곳 · 일정 {count}개)</span>}
        </button>
      </header>
      <div className="page">
        <div className="cols c2">
          <div className="card">
            <h4>1. 클로드 AI 답변 붙여넣기</h4>
            <div className="field">
              <textarea
                className="imp-text"
                aria-label="클로드 AI 답변"
                placeholder={'클로드 AI의 답변을 통째로 붙여 넣어도 됩니다. JSON 부분만 읽습니다.\n{ "format": "texam-import", "version": 1, "universities": [ … ] }'}
                value={text}
                spellCheck={false}
                onChange={(e) => {
                  setOff(new Set());
                  setText(e.target.value);
                }}
              />
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
              <label className="btn sec sm">
                <Icon name="doc" size={16} />
                .json 파일 선택
                <input type="file" accept=".json,.txt,application/json,text/plain" onChange={pickFile} hidden />
              </label>
              <button className="btn sec sm" onClick={() => copy('prompt')}>
                <Icon name="share" size={16} />
                프롬프트 복사
              </button>
              {text && (
                <button className="btn ghost sm" onClick={() => setText('')}>
                  지우기
                </button>
              )}
            </div>
          </div>
          <div className="card">
            <h4>{result ? '2. 검사 결과' : '처음 쓰는 방법'}</h4>
            {!result && (
              <>
                <ol className="imp-howto">
                  <li>
                    claude.ai에서 프로젝트(예: "편입 모집요강 추출")를 만들고, <b>프롬프트</b>를 복사해 프로젝트 지침에 붙여 넣습니다. 한 번만 하면 됩니다.
                  </li>
                  <li>
                    대학마다 프로젝트 안에서 새 대화를 열고, 모집요강 PDF를 첨부한 뒤 <b>질문 양식</b>에 학과·계열을 채워 보냅니다.
                  </li>
                  <li>클로드 AI의 답변을 통째로 복사해 왼쪽에 붙여 넣습니다. 날짜·시각 형식, 달력 기간, 일정 순서를 검사한 뒤 미리보기를 보여 줍니다.</li>
                </ol>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button className="btn sec sm" onClick={() => copy('prompt')}>프롬프트 복사</button>
                  <button className="btn sec sm" onClick={() => copy('request')}>질문 양식 복사</button>
                </div>
                <p className="sub" style={{ margin: '10px 0 0' }}>클로드 AI가 만든 값은 틀릴 수 있습니다. 등록 전에 시험 날짜·시각은 모집요강 원문과 꼭 맞춰 보세요.</p>
              </>
            )}
            {result && errors.length === 0 && warns.length === 0 && (
              <div className="warnbox ok">문제없이 읽었습니다. 아래 미리보기를 모집요강과 한 번 더 맞춰 보세요.</div>
            )}
            {result && (errors.length > 0 || warns.length > 0) && (
              <ul className="imp-issues">
                {errors.map((i, k) => (
                  <li key={`e${k}`} className="e">
                    <span className="pill bad">빠짐</span> <b>{i.where}</b> {i.message}
                  </li>
                ))}
                {warns.map((i, k) => (
                  <li key={`w${k}`}>
                    <span className="pill warn">확인</span> <b>{i.where}</b> {i.message}
                  </li>
                ))}
              </ul>
            )}
            {data?.source.file && (
              <p className="sub" style={{ margin: '10px 0 0' }}>
                모집요강: {data.source.file}
                {data.source.published && ` (${data.source.published})`}
              </p>
            )}
          </div>
        </div>

        {previews.map((p) => (
          <UnivPreview key={p.key} p={p} on={on} toggle={toggle} overlapOf={overlapOf} source={data!.source} />
        ))}
      </div>
    </>
  );
}

function UnivPreview({
  p,
  on,
  toggle,
  overlapOf,
  source,
}: {
  p: Preview;
  on: (k: string) => boolean;
  toggle: (k: string) => void;
  overlapOf: Map<string, { level: 'conflict' | 'warn'; with: string }[]>;
  source: ImportData['source'];
}) {
  const enabled = on(p.key);
  const nChanged = p.events.filter((c) => c.kind !== 'same').length + p.fields.length + p.docs.length;
  const nothing = p.existing && nChanged === 0 && p.u.checks.length === 0;
  const k = (s: string) => `${p.key}:${s}`;
  const check = (id: string, disabled = false) => (
    <input type="checkbox" aria-label="가져오기" checked={!disabled && enabled && on(id)} disabled={disabled || !enabled} onChange={() => toggle(id)} />
  );

  return (
    <section className={'card imp-u' + (enabled ? '' : ' off')} style={{ ['--u' as string]: p.color }} aria-label={`${p.u.name} ${p.u.department}`}>
      <div className="imp-uh">
        <label className="imp-all">
          <input type="checkbox" checked={enabled} onChange={() => toggle(p.key)} aria-label={`${p.u.name} 가져오기`} />
        </label>
        <span className="ab">{p.u.short_name}</span>
        <div style={{ minWidth: 0 }}>
          <h3>
            {p.u.name} <span className="muted">{p.u.department}</span>
          </h3>
          <span className="sub">
            {p.existing ? (nothing ? '이미 등록된 대학 · 바뀐 것 없음' : `이미 등록된 대학 · 바뀐 것 ${nChanged}개만 반영`) : '새 대학으로 등록 · 수험 번호·지망·교통은 등록 후 직접 입력'}
          </span>
        </div>
        <span className="sp" />
        <span className={'pill' + (p.existing ? ' warn' : ' ok')}>{p.existing ? '기존 대학' : '새 대학'}</span>
      </div>

      {/* 대학 정보 */}
      {!p.existing && <UnivInfo u={p.u} />}
      {p.fields.length > 0 && (
        <>
          <div className="sec-t">바뀐 대학 정보</div>
          <div className="tblwrap flat">
            <table className="tbl">
              <tbody>
                {p.fields.map((c) => (
                  <tr key={c.field} className={on(k(`f:${c.field}`)) ? '' : 'skip'}>
                    <td className="ck">{check(k(`f:${c.field}`))}</td>
                    <td>{IMPORT_UNIV_LABEL[c.field]}</td>
                    <td className="wrap"><span className="before">{fieldText(c.field, c.before) || '(비어 있음)'}</span> → <b>{fieldText(c.field, c.after)}</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* 일정 */}
      <div className="sec-t">일정 {p.events.length}개</div>
      <div className="tblwrap flat">
        <table className="tbl">
          <thead>
            <tr>
              <th className="ck" />
              <th>일정</th>
              <th>날짜</th>
              <th>시각</th>
              <th>장소</th>
              <th>근거</th>
              <th>상태</th>
            </tr>
          </thead>
          <tbody>
            {p.events.map((c, j) => {
              const id = k(`e${j}`);
              const e = c.incoming;
              const ov = overlapOf.get(id) ?? [];
              const ch = c.kind === 'changed' ? new Map(c.changes.map((x) => [x.field, x.before])) : null;
              const was = (field: string, now: string) => {
                if (!ch?.has(field as never)) return now;
                const b = ch.get(field as never) as string | null;
                return <><span className="before">{b ? (field.endsWith('_date') ? formatMD(b) : b) : '없음'}</span> → <b>{now}</b></>;
              };
              return (
                <tr key={id} className={c.kind === 'same' || !on(id) ? 'skip' : ''}>
                  <td className="ck">{check(id, c.kind === 'same')}</td>
                  <td>
                    <span className="sym">{EVENT_TYPES[e.event_type].symbol}</span> {eventName(e)}
                  </td>
                  <td className="num-sm">{ch && (ch.has('start_date') || ch.has('end_date')) ? was(ch.has('start_date') ? 'start_date' : 'end_date', dateText(e)) : dateText(e)}</td>
                  <td className="num-sm">{timeText(e) || <span className="muted">-</span>}{ch && ['check_in_time', 'start_time', 'end_time'].some((x) => ch.has(x as never)) && <span className="pill warn" style={{ marginLeft: 6 }}>시각 변경</span>}</td>
                  <td className="wrap">{e.venue || <span className="muted">-</span>}</td>
                  <td className="muted">{e.source || '-'}</td>
                  <td>
                    {c.kind === 'new' && <span className="pill ok">새 일정</span>}
                    {c.kind === 'changed' && <span className="pill warn">바뀜</span>}
                    {c.kind === 'same' && <span className="pill">같음</span>}
                    {ov.map((o, n) => (
                      <span key={n} className={'pill ' + (o.level === 'conflict' ? 'bad' : 'warn')} style={{ marginLeft: 4 }}>
                        {o.level === 'conflict' ? '시간 충돌' : '간격 주의'}: {o.with}
                      </span>
                    ))}
                  </td>
                </tr>
              );
            })}
            {p.missing.map((e) => (
              <tr key={e.id} className="skip">
                <td className="ck" />
                <td>
                  <span className="sym">{EVENT_TYPES[e.event_type].symbol}</span> {eventName(e)}
                </td>
                <td className="num-sm">{dateText(e)}</td>
                <td className="num-sm">{timeText(e)}</td>
                <td>{e.venue}</td>
                <td />
                <td><span className="pill">모집요강에 없음 · 그대로 둠</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* 서류 */}
      {p.docs.length > 0 && (
        <>
          <div className="sec-t">{p.existing ? '새 서류' : '제출 서류'}</div>
          <div className="opts">
            {p.docs.map((d, j) => (
              <label key={j}>
                {check(k(`d${j}`))}
                {d.doc_type === 'other' ? d.custom_name || '기타' : DOC_TYPE_LABEL[d.doc_type]}
                {d.submit_method && <span className="muted"> · {SUBMIT_METHOD_LABEL[d.submit_method]}{d.mail_basis && ` (${d.mail_basis === 'postmark' ? '소인' : '도착'} 기준)`}</span>}
                {d.original_required && <span className="muted"> · 원본</span>}
              </label>
            ))}
          </div>
        </>
      )}

      {/* 확인할 항목 */}
      {p.u.checks.length > 0 && (
        <div className="warnbox" style={{ marginTop: 12 }}>
          <Icon name="warn" size={18} />
          <div>
            <b>확인 필요</b> (모집요강에서 확정되지 않았거나 해석이 애매한 항목)
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              {p.u.checks.map((c, j) => (
                <li key={j}>{c}</li>
              ))}
            </ul>
            {p.existing ? (
              <label style={{ display: 'inline-flex', gap: 6, marginTop: 6, alignItems: 'center' }}>
                {check(k('memo'))} 대학 메모에 덧붙이기
              </label>
            ) : (
              <div className="sub" style={{ marginTop: 4 }}>대학 메모에 남깁니다{source.file ? ' (모집요강 파일 이름 포함)' : ''}.</div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function UnivInfo({ u }: { u: ImportUniversity }) {
  const rows = (Object.keys(IMPORT_UNIV_LABEL) as ImportUnivField[]).map((f) => [IMPORT_UNIV_LABEL[f], fieldText(f, u.info[f])] as const).filter(([, v]) => v);
  if (!rows.length) return null;
  return (
    <dl className="imp-info">
      {rows.map(([l, v]) => (
        <div key={l}>
          <dt>{l}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function fieldText(f: ImportUnivField, v: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  switch (f) {
    case 'exam_types':
      return (v as (keyof typeof EXAM_TYPE_LABEL)[]).map((t) => EXAM_TYPE_LABEL[t]).join(' + ');
    case 'stage_type':
      return v === 'two' ? '2단계' : '1단계';
    case 'apply_agency':
      return AGENCY_LABEL[v as keyof typeof AGENCY_LABEL];
    case 'application_fee':
      return `${(v as number).toLocaleString('ko-KR')}원`;
    case 'quota':
      return `${v}명`;
    default:
      return String(v);
  }
}

function dateText(e: Pick<ImportEvent, 'start_date' | 'end_date'>): string {
  return e.end_date ? `${formatMD(e.start_date)} ~ ${formatMD(e.end_date)}` : formatMD(e.start_date);
}

function timeText(e: Pick<ImportEvent, 'event_type' | 'check_in_time' | 'start_time' | 'end_time'>): string {
  const ci = hhmm(e.check_in_time);
  const st = hhmm(e.start_time);
  const et = hhmm(e.end_time);
  if (EVENT_TYPES[e.event_type].timed) return [ci && `입실 ${ci}`, st && (et ? `${st}~${et}` : st)].filter(Boolean).join(' · ');
  if (EVENT_TYPES[e.event_type].deadline) return [st && `${st}부터`, et && `${et}까지`].filter(Boolean).join(' · ');
  return st ?? (et ? `${et}까지` : '');
}
