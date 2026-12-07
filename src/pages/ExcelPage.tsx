import { useState } from 'react';
import { useFamily } from '../app/state';
import { saveFile } from '../lib/browser';
import { buildWorkbook, univRows, xlsxFileName } from '../lib/xlsx';
import { Icon } from '../ui/Icon';
import { useToast } from '../ui/toast';

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** 엑셀로 저장: 대학별 정리 + 날짜순 일정 두 시트 */
export function ExcelPage() {
  const f = useFamily();
  const toast = useToast();
  const [withNa, setWithNa] = useState(false);
  const [busy, setBusy] = useState(false);
  const opt = { today: f.today, includeNotApplying: withNa };
  const rows = univRows(f.universities, f.events, opt);
  const nEvents = rows.reduce((s, r) => s + r.values.events.length, 0);
  const nNa = f.universities.filter((u) => u.not_applying).length;

  async function save() {
    setBusy(true);
    try {
      const buf = await buildWorkbook(f.universities, f.events, opt);
      await saveFile(xlsxFileName(f.today), buf, XLSX_TYPE);
      toast(`엑셀로 저장했습니다: 대학 ${rows.length}곳, 일정 ${nEvents}개`);
    } catch (e) {
      toast(`저장하지 못했습니다: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <header className="topbar">
        <h1>엑셀로 저장</h1>
        <span className="sub">대학별 정리 · 날짜순 일정 (.xlsx)</span>
        <span className="sp" />
        <button className="btn pri" onClick={save} disabled={busy || rows.length === 0}>
          <Icon name="table" size={18} />
          {busy ? '만드는 중…' : '엑셀 파일 저장'}
        </button>
      </header>
      <div className="page">
        <div className="cols c2">
          <div className="card">
            <h4>파일에 들어가는 것</h4>
            <ol className="imp-howto">
              <li>
                <b>대학별 정리</b>: 대학, 학과, 접수처, 수험 번호, 전형료 결제, 수험표 출력, 전형, 우선순위, 결과, 등록된 일정(한 칸에 한 줄씩)
              </li>
              <li>
                <b>날짜순 일정</b>: 날짜, 시각, 대학, 학과, 일정, 장소·메모, 완료 체크. 머리글에서 대학·일정별로 걸러 볼 수 있습니다.
              </li>
            </ol>
            <p className="sub" style={{ margin: '8px 0 0' }}>
              글꼴은 나눔고딕(본문 12pt, 대학 이름 15pt, 제목 18pt)입니다. 나눔고딕이 없는 컴퓨터에서는 비슷한 글꼴로 보입니다. A4 가로 한 장 폭에 맞춰 인쇄되고, 머리글은 쪽마다 반복됩니다.
            </p>
            {nNa > 0 && (
              <label className="done-ck" style={{ marginTop: 12 }}>
                <input type="checkbox" checked={withNa} onChange={(e) => setWithNa(e.target.checked)} />
                "지원 안 함" 대학도 넣기 ({nNa}곳)
              </label>
            )}
            <button className="btn pri block" style={{ marginTop: 16 }} onClick={save} disabled={busy || rows.length === 0}>
              <Icon name="table" size={18} />
              {busy ? '만드는 중…' : `엑셀 파일 저장 (대학 ${rows.length}곳 · 일정 ${nEvents}개)`}
            </button>
          </div>
          <div className="card">
            <h4>미리 보기 · 대학 {rows.length}곳</h4>
            {rows.length === 0 ? (
              <p className="empty">저장할 대학이 없습니다.</p>
            ) : (
              <div className="tblwrap flat">
                <table className="tbl">
                  <thead>
                    <tr>
                      <th>대학</th>
                      <th className="hide-m">학과</th>
                      <th>결제</th>
                      <th>일정</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(({ univ: u, values: v }) => (
                      <tr key={u.id} className={u.not_applying ? 'na' : undefined} style={{ ['--u' as string]: u.color }}>
                        <td>
                          <span className="uc">
                            <span className="ab">{u.short_name}</span>
                            <span className="n">{u.name}</span>
                          </span>
                        </td>
                        <td className="hide-m">{u.department}</td>
                        <td><span className={'pill' + (u.fee_paid ? ' ok' : ' bad')}>{u.fee_paid ? '결제 완료' : '미결제'}</span></td>
                        <td>{v.events.length}개</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
