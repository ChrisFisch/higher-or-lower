-- Higher or Lower: complete database setup.
-- Supabase dashboard > SQL Editor > paste this whole file > Run.
-- Safe to run again: it keeps existing quizzes and games.
--
-- Nobody can read the tables directly. Everything goes through the functions
-- below, so players never receive the values of champions still in the pool.

-- ---------- Tables ----------
create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create table if not exists public.quizzes (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  question text not null,
  unit text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists public.quiz_items (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes(id) on delete cascade,
  pos int not null,
  name text not null,
  value numeric not null,
  image_url text
);
create index if not exists quiz_items_quiz on public.quiz_items(quiz_id);

create table if not exists public.games (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  title text not null,
  question text not null,
  unit text not null default '',
  status text not null default 'lobby' check (status in ('lobby','active','finished')),
  current_team int not null default 1 check (current_team in (1,2)),
  lives int not null default 3,
  lives1 int not null default 3,
  lives2 int not null default 3,
  turn_no int not null default 0,
  turn_seconds int not null default 0,
  turn_ends_at timestamptz,
  last_event jsonb,
  version int not null default 1,
  created_at timestamptz not null default now()
);

-- Upgrade from the first version, which counted points instead of lives.
alter table public.games
  add column if not exists lives int not null default 3,
  add column if not exists lives1 int not null default 3,
  add column if not exists lives2 int not null default 3,
  drop column if exists score1,
  drop column if exists score2;
drop function if exists public.create_game(uuid, int, int);

create table if not exists public.game_items (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null references public.games(id) on delete cascade,
  name text not null,
  value numeric not null,
  image_url text,
  pool_pos double precision not null default random(),
  placed boolean not null default false,
  placed_by int
);
create index if not exists game_items_game on public.game_items(game_id);

create table if not exists public.players (
  token uuid primary key default gen_random_uuid(),
  game_id uuid not null references public.games(id) on delete cascade,
  name text not null,
  team int not null check (team in (1,2)),
  joined_at timestamptz not null default now()
);
create index if not exists players_game on public.players(game_id);

-- The only readable table. It just tells browsers "game X changed, refetch".
create table if not exists public.game_signals (
  game_id uuid primary key references public.games(id) on delete cascade,
  version int not null
);

alter table public.admins       enable row level security;
alter table public.quizzes      enable row level security;
alter table public.quiz_items   enable row level security;
alter table public.games        enable row level security;
alter table public.game_items   enable row level security;
alter table public.players      enable row level security;
alter table public.game_signals enable row level security;

revoke all on public.admins, public.quizzes, public.quiz_items, public.games,
  public.game_items, public.players, public.game_signals from anon, authenticated;
grant select on public.game_signals to anon, authenticated;
drop policy if exists "anyone can watch signals" on public.game_signals;
create policy "anyone can watch signals" on public.game_signals
  for select to anon, authenticated using (true);

do $$ begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public'
                   and tablename = 'game_signals') then
    alter publication supabase_realtime add table public.game_signals;
  end if;
end $$;

-- ---------- Internal helpers ----------
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from admins where user_id = auth.uid());
$$;

create or replace function public._require_admin() returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not is_admin() then raise exception 'Admin login required'; end if;
end $$;

create or replace function public._bump(p_game uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v int;
begin
  update games set version = version + 1 where id = p_game returning version into v;
  insert into game_signals(game_id, version) values (p_game, v)
    on conflict (game_id) do update set version = excluded.version;
end $$;

-- Locks the game row, so simultaneous moves are handled one after another.
create or replace function public._lock_game(p_code text) returns public.games
language plpgsql security definer set search_path = public, pg_temp as $$
declare g games;
begin
  select * into g from games where code = upper(trim(p_code)) for update;
  if not found then raise exception 'Game not found'; end if;
  return g;
end $$;

create or replace function public._next_turn(p_game uuid, p_event jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update games set
    current_team = 3 - current_team,
    turn_no = turn_no + 1,
    turn_ends_at = case when turn_seconds > 0 then now() + make_interval(secs => turn_seconds) end,
    last_event = p_event
  where id = p_game;
  perform _bump(p_game);
end $$;

-- Takes a life from the active team. No lives left ends the game, with one
-- exception: turns alternate, so odd turns belong to the starting team. If it
-- goes out while the other team is on its last life, that team gets a final
-- turn. Wrong = draw, right = win.
create or replace function public._lose_life(p_game uuid, p_event jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare g games;
begin
  update games set lives1 = lives1 - (current_team = 1)::int,
                   lives2 = lives2 - (current_team = 2)::int
  where id = p_game returning * into g;
  if least(g.lives1, g.lives2) > 0
     or (g.turn_no % 2 = 1 and greatest(g.lives1, g.lives2) = 1) then
    perform _next_turn(p_game, p_event);
  else
    update games set status = 'finished', turn_ends_at = null, last_event = p_event where id = p_game;
    perform _bump(p_game);
  end if;
end $$;

-- ---------- Admin: quizzes ----------
create or replace function public.list_quizzes() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform _require_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', q.id, 'title', q.title, 'question', q.question,
      'count', (select count(*) from quiz_items i where i.quiz_id = q.id)
    ) order by q.updated_at desc) from quizzes q), '[]');
end $$;

create or replace function public.get_quiz(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r jsonb;
begin
  perform _require_admin();
  select jsonb_build_object('id', q.id, 'title', q.title, 'question', q.question, 'unit', q.unit,
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'name', i.name, 'value', i.value, 'image_url', i.image_url) order by i.pos)
      from quiz_items i where i.quiz_id = q.id), '[]'))
  into r from quizzes q where q.id = p_id;
  if r is null then raise exception 'Quiz not found'; end if;
  return r;
end $$;

create or replace function public.save_quiz(p_quiz jsonb) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid := nullif(p_quiz->>'id', '')::uuid;
begin
  perform _require_admin();
  if coalesce(trim(p_quiz->>'title'), '') = '' or coalesce(trim(p_quiz->>'question'), '') = '' then
    raise exception 'Title and question are required';
  end if;
  if jsonb_array_length(coalesce(p_quiz->'items', '[]')) < 3 then
    raise exception 'A quiz needs at least 3 entries';
  end if;
  if exists (select 1 from jsonb_array_elements(p_quiz->'items') e
             where coalesce(trim(e->>'name'), '') = '' or e->>'value' is null) then
    raise exception 'Every entry needs a name and a value';
  end if;
  if exists (select 1 from jsonb_array_elements(p_quiz->'items') e
             where coalesce(e->>'image_url', '') <> '' and e->>'image_url' !~* '^https?://') then
    raise exception 'Image URLs must start with https://';
  end if;

  if v_id is null then
    insert into quizzes(title, question, unit)
    values (trim(p_quiz->>'title'), trim(p_quiz->>'question'), trim(coalesce(p_quiz->>'unit', '')))
    returning id into v_id;
  else
    update quizzes set title = trim(p_quiz->>'title'), question = trim(p_quiz->>'question'),
      unit = trim(coalesce(p_quiz->>'unit', '')), updated_at = now() where id = v_id;
    if not found then raise exception 'Quiz not found'; end if;
    delete from quiz_items where quiz_id = v_id;
  end if;

  insert into quiz_items(quiz_id, pos, name, value, image_url)
  select v_id, n, trim(e->>'name'), (e->>'value')::numeric, nullif(e->>'image_url', '')
  from jsonb_array_elements(p_quiz->'items') with ordinality t(e, n);
  return v_id;
end $$;

create or replace function public.delete_quiz(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform _require_admin();
  delete from quizzes where id = p_id;
end $$;

-- ---------- Admin: games ----------
-- p_first: 1 or 2 = that team starts, 0 = random.
create or replace function public.create_game(p_quiz uuid, p_seconds int, p_first int, p_lives int) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  q quizzes; v_code text; v_game uuid;
  v_lives int := greatest(1, least(coalesce(p_lives, 3), 10));
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
begin
  perform _require_admin();
  select * into q from quizzes where id = p_quiz;
  if not found then raise exception 'Quiz not found'; end if;

  -- Housekeeping: finished or abandoned games disappear after a week.
  delete from games where created_at < now() - interval '7 days';

  loop
    select string_agg(substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1), '')
      into v_code from generate_series(1, 5);
    exit when not exists (select 1 from games where code = v_code);
  end loop;

  insert into games(code, title, question, unit, lives, lives1, lives2, turn_seconds, current_team)
  values (v_code, q.title, q.question, q.unit, v_lives, v_lives, v_lives, greatest(0, least(coalesce(p_seconds, 0), 3600)),
          case when p_first in (1, 2) then p_first else 1 + floor(random() * 2)::int end)
  returning id into v_game;
  insert into game_items(game_id, name, value, image_url)
    select v_game, name, value, image_url from quiz_items where quiz_id = p_quiz;
  perform _bump(v_game);
  return v_code;
end $$;

create or replace function public.start_game(p_code text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare g games;
begin
  perform _require_admin();
  g := _lock_game(p_code);
  if g.status <> 'lobby' then raise exception 'Game has already started'; end if;

  -- The middle entry opens the line (with an even count: the lower middle).
  update game_items set placed = true where id = (
    select id from game_items where game_id = g.id order by value, id
    offset (select (count(*) - 1) / 2 from game_items where game_id = g.id) limit 1);
  update games set status = 'active', turn_no = 1,
    turn_ends_at = case when turn_seconds > 0 then now() + make_interval(secs => turn_seconds) end
  where id = g.id;
  perform _bump(g.id);
end $$;

create or replace function public.skip_turn(p_code text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare g games;
begin
  perform _require_admin();
  g := _lock_game(p_code);
  if g.status <> 'active' then raise exception 'Game is not running'; end if;
  if least(g.lives1, g.lives2) = 0 then -- Skipping the final turn ends the game.
    update games set status = 'finished', turn_ends_at = null, last_event = null where id = g.id;
    perform _bump(g.id);
  else
    perform _next_turn(g.id, jsonb_build_object('type', 'skip', 'team', g.current_team));
  end if;
end $$;

create or replace function public.end_game(p_code text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare g games;
begin
  perform _require_admin();
  g := _lock_game(p_code);
  update games set status = 'finished', turn_ends_at = null, last_event = null where id = g.id;
  perform _bump(g.id);
end $$;

-- ---------- Players ----------
create or replace function public.join_game(p_code text, p_name text, p_team int) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare g games; v_token uuid;
begin
  g := _lock_game(p_code);
  if g.status = 'finished' then raise exception 'This game is over'; end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'Please enter a name'; end if;
  if p_team is null or p_team not in (1, 2) then raise exception 'Please choose a team'; end if;
  if (select count(*) from players where game_id = g.id) >= 50 then raise exception 'This game is full'; end if;
  insert into players(game_id, name, team) values (g.id, left(trim(p_name), 24), p_team)
    returning token into v_token;
  perform _bump(g.id);
  return v_token;
end $$;

create or replace function public.leave_game(p_code text, p_token uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare g games;
begin
  g := _lock_game(p_code);
  delete from players where token = p_token and game_id = g.id;
  if found then perform _bump(g.id); end if;
end $$;

-- What a browser may know. During the game only the opening entry (placed by
-- no team) comes with its value. Everything is revealed once it is finished.
create or replace function public.get_game(p_code text, p_token uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare g games;
begin
  select * into g from games where code = upper(trim(p_code));
  if not found then raise exception 'Game not found'; end if;
  return jsonb_build_object(
    'id', g.id, 'code', g.code, 'title', g.title, 'question', g.question, 'unit', g.unit,
    'status', g.status, 'current_team', g.current_team, 'lives', g.lives, 'lives1', g.lives1, 'lives2', g.lives2,
    'turn_no', g.turn_no, 'turn_seconds', g.turn_seconds, 'last_event', g.last_event,
    'version', g.version,
    'seconds_left', extract(epoch from g.turn_ends_at - now()),
    'me', (select jsonb_build_object('name', name, 'team', team)
           from players where token = p_token and game_id = g.id),
    'players', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'team', team) order by joined_at)
                from players where game_id = g.id), '[]'),
    'line', case when g.status = 'lobby' then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'image_url', image_url,
               'value', case when placed_by is null or g.status = 'finished' then value end, 'team', placed_by, 'placed', placed) order by value, id)
      from game_items where game_id = g.id and (placed or g.status = 'finished')), '[]') end,
    'pool', case when g.status <> 'active' then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'image_url', image_url) order by pool_pos)
      from game_items where game_id = g.id and not placed), '[]') end
  );
end $$;

-- p_after: the placed entry directly left of the chosen gap (null = far left).
-- The admin may also move, for whichever team's turn it is.
create or replace function public.place_item(
  p_code text, p_token uuid, p_item uuid, p_after uuid, p_turn int) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  g games; pl players; it game_items; l game_items; r game_items; ok boolean; ev jsonb;
begin
  g := _lock_game(p_code);
  if g.status <> 'active' then raise exception 'Game is not running'; end if;
  select * into pl from players where token = p_token and game_id = g.id;
  if pl.token is null and not is_admin() then raise exception 'Join a team first'; end if;
  if pl.token is not null and pl.team <> g.current_team then raise exception 'It is the other team''s turn'; end if;
  if p_turn is distinct from g.turn_no then raise exception 'That turn is already over'; end if;
  -- One second of grace for network delay.
  if g.turn_ends_at < now() - interval '1 second' then raise exception 'Time is up'; end if;

  select * into it from game_items where id = p_item and game_id = g.id and not placed;
  if it.id is null then raise exception 'That entry is no longer in the pool'; end if;
  if p_after is not null then
    select * into l from game_items where id = p_after and game_id = g.id and placed;
    if l.id is null then raise exception 'Invalid position'; end if;
  end if;
  select * into r from game_items
    where game_id = g.id and placed and (p_after is null or (value, id) > (l.value, l.id))
    order by value, id limit 1;

  -- Equal values count as correct on either side.
  ok := (l.id is null or it.value >= l.value) and (r.id is null or it.value <= r.value);
  ev := jsonb_build_object('type', case when ok then 'correct' else 'wrong' end,
    'team', g.current_team, 'player', pl.name, 'item_id', it.id, 'item', it.name,
    'left', l.name, 'right', r.name, 'left_id', l.id);

  if not ok then
    perform _lose_life(g.id, ev);
  else
    update game_items set placed = true, placed_by = g.current_team where id = it.id;
    if least(g.lives1, g.lives2) = 0
       or not exists (select 1 from game_items where game_id = g.id and not placed) then
      update games set status = 'finished', turn_ends_at = null, last_event = ev where id = g.id;
      perform _bump(g.id);
    else
      perform _next_turn(g.id, ev);
    end if;
  end if;
  return ok;
end $$;

-- Any open browser may report a timeout; the server checks the clock itself.
create or replace function public.expire_turn(p_code text, p_turn int) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare g games;
begin
  g := _lock_game(p_code);
  if g.status = 'active' and g.turn_no = p_turn and g.turn_ends_at <= now() - interval '1 second' then
    perform _lose_life(g.id, jsonb_build_object('type', 'timeout', 'team', g.current_team));
  end if;
end $$;

-- ---------- Function permissions ----------
revoke execute on function
  public._require_admin(), public._bump(uuid), public._lock_game(text), public._next_turn(uuid, jsonb),
  public._lose_life(uuid, jsonb),
  public.list_quizzes(), public.get_quiz(uuid), public.save_quiz(jsonb), public.delete_quiz(uuid),
  public.create_game(uuid, int, int, int), public.start_game(text), public.skip_turn(text), public.end_game(text)
  from public, anon, authenticated;
grant execute on function
  public.list_quizzes(), public.get_quiz(uuid), public.save_quiz(jsonb), public.delete_quiz(uuid),
  public.create_game(uuid, int, int, int), public.start_game(text), public.skip_turn(text), public.end_game(text)
  to authenticated;
grant execute on function
  public.is_admin(), public.join_game(text, text, int), public.leave_game(text, uuid),
  public.get_game(text, uuid), public.place_item(text, uuid, uuid, uuid, int), public.expire_turn(text, int)
  to anon, authenticated;

-- ---------- Image storage: public to view, only the admin can upload ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('quiz-images', 'quiz-images', true, 2097152, array['image/webp', 'image/png', 'image/jpeg'])
on conflict (id) do nothing;
drop policy if exists "admin uploads quiz images" on storage.objects;
create policy "admin uploads quiz images" on storage.objects
  for insert to authenticated with check (bucket_id = 'quiz-images' and public.is_admin());
