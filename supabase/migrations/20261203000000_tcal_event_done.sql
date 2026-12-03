-- 일정 "완료" 체크: 달력에서 처리한 일정을 흐리게 표시한다.
-- 권한은 tcal_events 테이블 단위로 이미 authenticated에 있어 새로 grant하지 않는다.
alter table public.tcal_events
  add column done boolean not null default false;

-- 완료 체크만 바꾼 수정은 일정 변경으로 치지 않는다(updated_at 유지).
-- "변경된 일정만 내보내기"가 updated_at을 쓰기 때문.
-- 트리거는 이름 순서로 실행되므로 tcal_events_updated 뒤에 오도록 이름을 정했다.
create or replace function public.tcal_keep_updated_on_done()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if (to_jsonb(new) - 'done' - 'updated_at' - 'updated_by') = (to_jsonb(old) - 'done' - 'updated_at' - 'updated_by') then
    new.updated_at := old.updated_at;
    new.updated_by := old.updated_by;
  end if;
  return new;
end $$;

revoke execute on function public.tcal_keep_updated_on_done() from public, anon;

create trigger tcal_events_zz_done_only before update on public.tcal_events
  for each row execute function public.tcal_keep_updated_on_done();
