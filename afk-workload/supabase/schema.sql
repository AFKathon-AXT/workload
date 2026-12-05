-- Run only in the intended hackathon project. No changes to existing application tables.
create table if not exists public.afk_workspaces (
  id text primary key,
  payload jsonb not null,
  revision bigint not null default 1,
  updated_at timestamptz not null default now()
);
alter table public.afk_workspaces add column if not exists revision bigint not null default 1;
alter table public.afk_workspaces enable row level security;
-- No anon/authenticated policies: requests go through the scoped server API only.
revoke all on table public.afk_workspaces from anon, authenticated;
grant all on table public.afk_workspaces to service_role;

-- Optimistic compare-and-swap prevents last-write-wins across serverless instances.
create or replace function public.afk_save_workspace(p_id text, p_payload jsonb, p_expected_revision bigint)
returns bigint
language plpgsql security definer set search_path = public
as $$
declare next_revision bigint;
begin
  if p_expected_revision = 0 then
    insert into public.afk_workspaces(id, payload, revision)
      values(p_id, p_payload, 1) on conflict do nothing returning revision into next_revision;
  else
    update public.afk_workspaces set payload = p_payload,
      revision = revision + 1, updated_at = now()
      where id = p_id and revision = p_expected_revision
      returning revision into next_revision;
  end if;
  if next_revision is null then
    raise exception 'workspace changed' using errcode = '40001';
  end if;
  return next_revision;
end;
$$;
revoke all on function public.afk_save_workspace(text,jsonb,bigint) from public, anon, authenticated;
grant execute on function public.afk_save_workspace(text,jsonb,bigint) to service_role;
