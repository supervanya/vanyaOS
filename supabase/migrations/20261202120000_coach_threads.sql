-- Coach chat: threads of text/voice messages. Threads are archived, never deleted.
create table coach_threads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users default auth.uid(),
  title text not null,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table coach_messages (
  id uuid primary key,
  thread_id uuid not null references coach_threads on delete cascade,
  user_id uuid not null references auth.users default auth.uid(),
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  spoken boolean not null default false,
  created_at timestamptz not null default now()
);

create index coach_messages_thread on coach_messages (thread_id, created_at);

grant select, insert, update, delete on coach_threads, coach_messages to authenticated;

alter table coach_threads enable row level security;
alter table coach_messages enable row level security;

create policy "coach_threads_owner" on coach_threads
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Parent-ownership check, as on retros: no messages pointing at another user's thread.
create policy "coach_messages_owner" on coach_messages
  for all using (user_id = auth.uid())
  with check (
    user_id = auth.uid()
    and exists (select 1 from coach_threads t where t.id = thread_id and t.user_id = auth.uid())
  );

-- A new message bumps its thread to the top of the list.
create function touch_coach_thread() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  update public.coach_threads set updated_at = now() where id = new.thread_id;
  return new;
end;
$$;

create trigger coach_messages_touch_thread
  after insert on coach_messages
  for each row execute function touch_coach_thread();
