-- "지원 안 함" 표시: 데이터는 그대로 두고 달력·A4 인쇄·겹침 경고에서만 뺀다.
-- 권한은 tcal_universities 테이블 단위로 이미 authenticated에 있어 새로 grant하지 않는다.
alter table public.tcal_universities
  add column not_applying boolean not null default false;
