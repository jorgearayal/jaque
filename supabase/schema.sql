-- ============================================================================
-- Jaque · esquema Supabase (Etapa 1)
-- Pegar completo en Supabase → SQL Editor → Run. Es idempotente: se puede volver a correr.
-- ============================================================================

-- ---------------------------------------------------------------- perfiles
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null,
  display_name text not null default '',
  avatar_url text,
  -- rating vs bot por categoría de ritmo (y partidas con rating en cada una)
  b_bala int not null default 1200, b_blitz int not null default 1200, b_rapidas int not null default 1200, b_corr int not null default 1200,
  bg_bala int not null default 0, bg_blitz int not null default 0, bg_rapidas int not null default 0, bg_corr int not null default 0,
  -- rating online por categoría de ritmo (y partidas jugadas en cada una, para el factor K)
  r_bala int not null default 1200, r_blitz int not null default 1200, r_rapidas int not null default 1200, r_corr int not null default 1200,
  g_bala int not null default 0, g_blitz int not null default 0, g_rapidas int not null default 0, g_corr int not null default 0,
  bot_games int not null default 0, bot_w int not null default 0, bot_d int not null default 0, bot_l int not null default 0,
  on_games int not null default 0, on_w int not null default 0, on_d int not null default 0, on_l int not null default 0,
  created_at timestamptz not null default now(),
  constraint username_fmt check (username ~ '^[a-zA-Z0-9_]{3,20}$')
);
create unique index if not exists profiles_username_lower on public.profiles (lower(username));
-- migración: de un rating online único a uno por categoría
alter table public.profiles add column if not exists r_bala int not null default 1200,
  add column if not exists r_blitz int not null default 1200, add column if not exists r_rapidas int not null default 1200,
  add column if not exists r_corr int not null default 1200,
  add column if not exists g_bala int not null default 0, add column if not exists g_blitz int not null default 0,
  add column if not exists g_rapidas int not null default 0, add column if not exists g_corr int not null default 0;
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'rating_online') then
    update public.profiles set r_bala = rating_online, r_blitz = rating_online, r_rapidas = rating_online, r_corr = rating_online;
    alter table public.profiles drop column rating_online;
  end if;
end $$;
-- migración: de un rating vs bot único a uno por categoría
alter table public.profiles add column if not exists b_bala int not null default 1200,
  add column if not exists b_blitz int not null default 1200, add column if not exists b_rapidas int not null default 1200,
  add column if not exists b_corr int not null default 1200,
  add column if not exists bg_bala int not null default 0, add column if not exists bg_blitz int not null default 0,
  add column if not exists bg_rapidas int not null default 0, add column if not exists bg_corr int not null default 0;
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'rating_bot') then
    -- cada categoría parte del rating actual; el conteo de partidas sale del historial (para el factor K)
    update public.profiles p set b_bala = rating_bot, b_blitz = rating_bot, b_rapidas = rating_bot, b_corr = rating_bot,
      bg_bala = (select count(*) from public.games g where g.owner = p.id and g.mode = 'bot' and g.rated and public._tc_cat(g.tc) = 'bala'),
      bg_blitz = (select count(*) from public.games g where g.owner = p.id and g.mode = 'bot' and g.rated and public._tc_cat(g.tc) = 'blitz'),
      bg_rapidas = (select count(*) from public.games g where g.owner = p.id and g.mode = 'bot' and g.rated and public._tc_cat(g.tc) = 'rapidas'),
      bg_corr = (select count(*) from public.games g where g.owner = p.id and g.mode = 'bot' and g.rated and public._tc_cat(g.tc) = 'corr');
    alter table public.profiles drop column rating_bot;
  end if;
end $$;

-- crea el perfil al registrarse (nombre de usuario provisional único)
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  base text;
  cand text;
  n int := 0;
begin
  base := regexp_replace(coalesce(split_part(new.raw_user_meta_data->>'full_name', ' ', 1), split_part(new.email, '@', 1), 'jugador'), '[^a-zA-Z0-9_]', '', 'g');
  if length(base) < 3 then base := 'jugador'; end if;
  base := left(base, 14);
  cand := base;
  while exists (select 1 from public.profiles where lower(username) = lower(cand)) loop
    n := n + 1;
    cand := base || (100 + floor(random() * 900))::int;
    exit when n > 20;
  end loop;
  insert into public.profiles (id, username, display_name, avatar_url)
  values (new.id, cand, coalesce(new.raw_user_meta_data->>'full_name', cand), new.raw_user_meta_data->>'avatar_url')
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------- amistades
create table if not exists public.friendships (
  a uuid not null references public.profiles (id) on delete cascade,
  b uuid not null references public.profiles (id) on delete cascade,
  requested_by uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  primary key (a, b),
  check (a < b)
);

-- ---------------------------------------------------------------- partidas
create table if not exists public.games (
  id uuid primary key default gen_random_uuid(),
  mode text not null check (mode in ('online', 'corr', 'bot')),
  white uuid references public.profiles (id) on delete set null,
  black uuid references public.profiles (id) on delete set null,
  owner uuid references public.profiles (id) on delete cascade,   -- dueño (partidas vs bot)
  level int,                                                       -- nivel del bot
  tc text not null default 'none',                                -- '10+0', 'none', 'corr-3'
  base_ms int, inc_ms int not null default 0, corr_days int,
  sans text[] not null default '{}',
  white_ms int, black_ms int,
  last_move_at timestamptz not null default now(),
  status text not null default 'active' check (status in ('active', 'finished')),
  result text check (result in ('1-0', '0-1', '1/2-1/2')),
  reason text,
  rated boolean not null default true,
  draw_offer uuid,
  rematch_offer uuid,
  rematch_game uuid,
  white_rating int, black_rating int,
  white_delta int, black_delta int,
  opening_eco text, opening_name text,
  pgn text,
  analysis jsonb,
  created_at timestamptz not null default now(),
  ended_at timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists games_white on public.games (white, created_at desc);
create index if not exists games_black on public.games (black, created_at desc);
create index if not exists games_owner on public.games (owner, created_at desc);
alter table public.games add column if not exists client_id text;
create unique index if not exists games_owner_client on public.games (owner, client_id) where client_id is not null;

-- ---------------------------------------------------------------- desafíos
create table if not exists public.challenges (
  id uuid primary key default gen_random_uuid(),
  from_id uuid not null references public.profiles (id) on delete cascade,
  to_id uuid references public.profiles (id) on delete cascade,  -- null = desafío abierto por link
  code text unique,
  tc text not null,
  color text not null default 'r' check (color in ('w', 'b', 'r')),
  status text not null default 'open' check (status in ('open', 'accepted', 'declined', 'cancelled')),
  game_id uuid references public.games (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists challenges_to on public.challenges (to_id, status);
create index if not exists challenges_from on public.challenges (from_id, status);

-- ---------------------------------------------------------------- seguridad (RLS)
alter table public.profiles enable row level security;
alter table public.friendships enable row level security;
alter table public.games enable row level security;
alter table public.challenges enable row level security;

drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select to authenticated using (true);

drop policy if exists friendships_read on public.friendships;
create policy friendships_read on public.friendships for select to authenticated using (auth.uid() in (a, b));

drop policy if exists games_read on public.games;
create policy games_read on public.games for select to authenticated using (auth.uid() in (white, black, owner));

drop policy if exists challenges_read on public.challenges;
create policy challenges_read on public.challenges for select to authenticated using (auth.uid() in (from_id, to_id));

-- toda escritura pasa por las funciones de abajo (security definer); no hay insert/update directo
revoke insert, update, delete on public.profiles, public.friendships, public.games, public.challenges from anon, authenticated;
grant select on public.profiles, public.friendships, public.games, public.challenges to authenticated;

-- ---------------------------------------------------------------- utilidades

create or replace function public._require_me() returns uuid language plpgsql stable as $$
declare u uuid := auth.uid();
begin
  if u is null then raise exception 'No autenticado' using errcode = '28000'; end if;
  return u;
end $$;

-- delta Elo para un jugador (K 40 sus primeras 20 partidas, luego 20)
create or replace function public._elo_delta(me int, opp int, score numeric, games int) returns int
language sql immutable as $$
  select round((case when games < 20 then 40 else 20 end) * (score - 1 / (1 + power(10, (opp - me) / 400.0))))::int
$$;

create or replace function public._parse_tc(p_tc text, out base_ms int, out inc_ms int, out corr_days int)
language plpgsql immutable as $$
begin
  base_ms := null; inc_ms := 0; corr_days := null;
  if p_tc like 'corr-%' then
    corr_days := substr(p_tc, 6)::int;
    if corr_days not between 1 and 14 then raise exception 'Plazo inválido'; end if;
  elsif p_tc <> 'none' then
    if p_tc !~ '^\d{1,3}\+\d{1,2}$' then raise exception 'Reloj inválido'; end if;
    base_ms := split_part(p_tc, '+', 1)::int * 60000;
    inc_ms := split_part(p_tc, '+', 2)::int * 1000;
  end if;
end $$;

-- ---------------------------------------------------------------- perfil
create or replace function public.set_username(p_username text) returns public.profiles
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); r public.profiles;
begin
  if p_username !~ '^[a-zA-Z0-9_]{3,20}$' then raise exception 'Usa 3 a 20 letras, números o _'; end if;
  if exists (select 1 from profiles where lower(username) = lower(p_username) and id <> me) then
    raise exception 'Ese nombre de usuario ya existe';
  end if;
  update profiles set username = p_username where id = me returning * into r;
  return r;
end $$;

-- ---------------------------------------------------------------- amigos
create or replace function public.send_friend_request(p_username text) returns text
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); other uuid; x uuid; y uuid; cur public.friendships;
begin
  select id into other from profiles where lower(username) = lower(p_username);
  if other is null then raise exception 'No existe el usuario %', p_username; end if;
  if other = me then raise exception 'No puedes agregarte a ti mismo'; end if;
  if (select count(*) from friendships where requested_by = me and created_at > now() - interval '1 hour') >= 30 then
    raise exception 'Demasiadas solicitudes en la última hora. Espera un poco.';
  end if;
  x := least(me, other); y := greatest(me, other);
  select * into cur from friendships where a = x and b = y;
  if found then
    if cur.status = 'accepted' then return 'ya son amigos'; end if;
    if cur.requested_by <> me then  -- el otro ya me había invitado: aceptar
      update friendships set status = 'accepted' where a = x and b = y;
      return 'aceptada';
    end if;
    return 'pendiente';
  end if;
  insert into friendships (a, b, requested_by) values (x, y, me);
  return 'enviada';
end $$;

create or replace function public.respond_friend_request(p_other uuid, p_accept boolean) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me();
begin
  if p_accept then
    update friendships set status = 'accepted'
     where a = least(me, p_other) and b = greatest(me, p_other) and requested_by = p_other and status = 'pending';
  else
    delete from friendships where a = least(me, p_other) and b = greatest(me, p_other) and status = 'pending';
  end if;
end $$;

create or replace function public.remove_friend(p_other uuid) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me();
begin
  delete from friendships where a = least(me, p_other) and b = greatest(me, p_other);
end $$;

-- amigos (y solicitudes) con su perfil
drop function if exists public.my_friends();
create or replace function public.my_friends()
returns table (id uuid, username text, display_name text, avatar_url text,
               r_bala int, r_blitz int, r_rapidas int, r_corr int,
               on_games int, status text, incoming boolean)
language sql stable security definer set search_path = public as $$
  select p.id, p.username, p.display_name, p.avatar_url, p.r_bala, p.r_blitz, p.r_rapidas, p.r_corr, p.on_games,
         f.status, (f.requested_by <> auth.uid() and f.status = 'pending') as incoming
    from friendships f
    join profiles p on p.id = case when f.a = auth.uid() then f.b else f.a end
   where auth.uid() in (f.a, f.b)
   order by f.status, p.username
$$;

-- ranking entre amigos (incluye al usuario)
drop function if exists public.friends_ranking();
create or replace function public.friends_ranking()
returns table (id uuid, username text, display_name text, avatar_url text,
               r_bala int, r_blitz int, r_rapidas int, r_corr int, g_bala int, g_blitz int, g_rapidas int, g_corr int,
               b_bala int, b_blitz int, b_rapidas int, b_corr int, bg_bala int, bg_blitz int, bg_rapidas int, bg_corr int,
               on_games int, on_w int, on_d int, on_l int, is_me boolean)
language sql stable security definer set search_path = public as $$
  select p.id, p.username, p.display_name, p.avatar_url, p.r_bala, p.r_blitz, p.r_rapidas, p.r_corr,
         p.g_bala, p.g_blitz, p.g_rapidas, p.g_corr, p.b_bala, p.b_blitz, p.b_rapidas, p.b_corr,
         p.bg_bala, p.bg_blitz, p.bg_rapidas, p.bg_corr, p.on_games, p.on_w, p.on_d, p.on_l,
         p.id = auth.uid()
    from profiles p
   where p.id = auth.uid()
      or p.id in (select case when f.a = auth.uid() then f.b else f.a end
                    from friendships f where auth.uid() in (f.a, f.b) and f.status = 'accepted')
   order by p.r_blitz desc
$$;

-- ---------------------------------------------------------------- categoría de ritmo
-- Duración estimada = base + 40 × incremento (como Lichess): < 3 min bala, < 8 min blitz, resto rápidas.
-- Sin reloj y correspondencia comparten la categoría 'corr'.
create or replace function public._tc_cat(p_tc text) returns text
language plpgsql immutable set search_path = public, pg_temp as $$
declare est int;
begin
  if p_tc is null or p_tc = 'none' or p_tc like 'corr-%' then return 'corr'; end if;
  est := split_part(p_tc, '+', 1)::int * 60 + 40 * split_part(p_tc, '+', 2)::int;
  if est < 180 then return 'bala'; elsif est < 480 then return 'blitz'; else return 'rapidas'; end if;
end $$;

create or replace function public._rating(p_user uuid, p_cat text) returns int
language sql stable security definer set search_path = public as $$
  select case p_cat when 'bala' then r_bala when 'blitz' then r_blitz when 'rapidas' then r_rapidas else r_corr end
    from profiles where id = p_user
$$;

-- ---------------------------------------------------------------- desafíos
create or replace function public._new_game(p_white uuid, p_black uuid, p_tc text, p_mode text) returns uuid
language plpgsql security definer set search_path = public as $$
declare t record; gid uuid;
begin
  select * into t from _parse_tc(p_tc);
  insert into games (mode, white, black, tc, base_ms, inc_ms, corr_days, white_ms, black_ms,
                     white_rating, black_rating)
  values (p_mode, p_white, p_black, p_tc, t.base_ms, t.inc_ms, t.corr_days, t.base_ms, t.base_ms,
          _rating(p_white, _tc_cat(p_tc)), _rating(p_black, _tc_cat(p_tc)))
  returning id into gid;
  return gid;
end $$;

create or replace function public.create_challenge(p_to_username text, p_tc text, p_color text)
returns public.challenges
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); other uuid; c public.challenges; v_code text;
begin
  perform _parse_tc(p_tc);
  if p_color not in ('w', 'b', 'r') then raise exception 'Color inválido'; end if;
  if (select count(*) from challenges where from_id = me and created_at > now() - interval '1 hour') >= 30 then
    raise exception 'Demasiados desafíos en la última hora. Espera un poco.';
  end if;
  if (select count(*) from challenges where from_id = me and status = 'open') >= 20 then
    raise exception 'Tienes 20 desafíos abiertos: cancela alguno antes de crear otro.';
  end if;
  if p_to_username is not null then
    select id into other from profiles where lower(username) = lower(p_to_username);
    if other is null then raise exception 'No existe el usuario %', p_to_username; end if;
    if other = me then raise exception 'No puedes desafiarte a ti mismo'; end if;
  else
    loop
      v_code := array_to_string(array(
        select substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + floor(random() * 32)::int, 1) from generate_series(1, 6)), '');
      exit when not exists (select 1 from challenges where code = v_code);
    end loop;
  end if;
  insert into challenges (from_id, to_id, code, tc, color) values (me, other, v_code, p_tc, p_color) returning * into c;
  return c;
end $$;

-- aceptar (por id, o por código si es abierto) → crea la partida
create or replace function public.accept_challenge(p_id uuid default null, p_code text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); c public.challenges; w uuid; b uuid; col text; gid uuid;
begin
  if p_id is not null then
    select * into c from challenges where id = p_id for update;
  else
    select * into c from challenges where code = upper(p_code) for update;
  end if;
  if not found then raise exception 'Desafío no encontrado'; end if;
  if c.status = 'accepted' and c.game_id is not null and me in (select white from games where id = c.game_id union select black from games where id = c.game_id) then
    return c.game_id;  -- reabrir link de un desafío ya aceptado
  end if;
  if c.status <> 'open' then raise exception 'El desafío ya no está disponible'; end if;
  if c.from_id = me then raise exception 'Es tu propio desafío: compártelo con un amigo'; end if;
  if c.to_id is not null and c.to_id <> me then raise exception 'Este desafío es para otra persona'; end if;
  col := case when c.color = 'r' then (case when random() < 0.5 then 'w' else 'b' end) else c.color end;
  if col = 'w' then w := c.from_id; b := me; else w := me; b := c.from_id; end if;
  gid := _new_game(w, b, c.tc, case when c.tc like 'corr-%' then 'corr' else 'online' end);
  update challenges set status = 'accepted', game_id = gid, to_id = coalesce(to_id, me) where id = c.id;
  return gid;
end $$;

create or replace function public.decline_challenge(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me();
begin
  update challenges set status = case when from_id = me then 'cancelled' else 'declined' end
   where id = p_id and status = 'open' and me in (from_id, to_id);
end $$;

-- ---------------------------------------------------------------- jugadas y reloj
-- Las jugadas las registra la Edge Function «jugar», que antes valida su legalidad con chess.js
-- y detecta mate, ahogado y tablas. Esta función solo la puede llamar el servidor (service_role).
drop function if exists public.make_move(uuid, int, text);
create or replace function public.server_move(p_user uuid, p_game uuid, p_ply int, p_san text,
                                              p_end_reason text default null, p_end_result text default null)
returns public.games
language plpgsql security definer set search_path = public as $$
declare
  g public.games; n int; mover text; left_ms int; el int;
begin
  select * into g from games where id = p_game for update;
  if not found then raise exception 'Partida no encontrada'; end if;
  if g.mode = 'bot' then raise exception 'Las partidas vs bot no se juegan aquí'; end if;
  if g.status <> 'active' then raise exception 'La partida terminó'; end if;
  n := coalesce(array_length(g.sans, 1), 0);
  if p_ply <> n + 1 then raise exception 'Jugada desfasada (esperaba %)', n + 1 using errcode = 'P0002'; end if;
  mover := case when n % 2 = 0 then 'w' else 'b' end;
  if (mover = 'w' and p_user is distinct from g.white) or (mover = 'b' and p_user is distinct from g.black) then
    raise exception 'No es tu turno';
  end if;

  if g.mode = 'online' and g.base_ms is not null then
    left_ms := case when mover = 'w' then g.white_ms else g.black_ms end;
    if n >= 1 then  -- el reloj de las blancas parte con su primera jugada
      el := (extract(epoch from (now() - g.last_move_at)) * 1000)::int;
      el := greatest(el - 250, 0);  -- compensa la demora de red de cada jugada (clave en bala)
      left_ms := left_ms - el;
      if left_ms <= 0 then
        perform _finish(g.id, case when mover = 'w' then '0-1' else '1-0' end, 'time', true);
        select * into g from games where id = p_game;
        return g;
      end if;
      left_ms := left_ms + g.inc_ms;
    end if;
    if mover = 'w' then g.white_ms := left_ms; else g.black_ms := left_ms; end if;
  end if;

  update games set sans = array_append(sans, p_san), white_ms = g.white_ms, black_ms = g.black_ms,
                   last_move_at = now(), updated_at = now(), draw_offer = null
   where id = p_game returning * into g;

  -- fin de partida detectado por el servidor (mate, ahogado, repetición, material, 50 jugadas)
  if p_end_reason in ('mate', 'stalemate', 'repetition', 'insufficient', 'fifty') then
    perform _finish(p_game, case when p_end_reason = 'mate' then (case when mover = 'w' then '1-0' else '0-1' end) else '1/2-1/2' end,
                    p_end_reason, true);
    select * into g from games where id = p_game;
  end if;
  return g;
end $$;

-- suma el resultado online a la categoría que corresponde (uso interno)
create or replace function public._apply_online(p_user uuid, p_cat text, p_delta int, p_score numeric) returns void
language plpgsql security definer set search_path = public as $$
begin
  update profiles set
    r_bala    = case when p_cat = 'bala'    then greatest(100, r_bala + p_delta)    else r_bala end,
    r_blitz   = case when p_cat = 'blitz'   then greatest(100, r_blitz + p_delta)   else r_blitz end,
    r_rapidas = case when p_cat = 'rapidas' then greatest(100, r_rapidas + p_delta) else r_rapidas end,
    r_corr    = case when p_cat = 'corr'    then greatest(100, r_corr + p_delta)    else r_corr end,
    g_bala = g_bala + (p_cat = 'bala')::int, g_blitz = g_blitz + (p_cat = 'blitz')::int,
    g_rapidas = g_rapidas + (p_cat = 'rapidas')::int, g_corr = g_corr + (p_cat = 'corr')::int,
    on_games = on_games + 1, on_w = on_w + (p_score = 1)::int, on_d = on_d + (p_score = 0.5)::int, on_l = on_l + (p_score = 0)::int
   where id = p_user;
end $$;

-- cierra la partida y actualiza ratings (uso interno)
create or replace function public._finish(p_game uuid, p_result text, p_reason text, p_rated boolean) returns void
language plpgsql security definer set search_path = public as $$
declare g public.games; pw public.profiles; pb public.profiles; sw numeric; dw int := 0; db int := 0; v_rated boolean;
        cat text; rw int; rb int; nw int; nb int;
begin
  select * into g from games where id = p_game for update;
  if g.status <> 'active' then return; end if;
  v_rated := p_rated and coalesce(array_length(g.sans, 1), 0) >= 2 and g.white is not null and g.black is not null;
  if v_rated then
    select * into pw from profiles where id = g.white for update;
    select * into pb from profiles where id = g.black for update;
    sw := case p_result when '1-0' then 1 when '0-1' then 0 else 0.5 end;
    cat := _tc_cat(g.tc);
    rw := case cat when 'bala' then pw.r_bala when 'blitz' then pw.r_blitz when 'rapidas' then pw.r_rapidas else pw.r_corr end;
    rb := case cat when 'bala' then pb.r_bala when 'blitz' then pb.r_blitz when 'rapidas' then pb.r_rapidas else pb.r_corr end;
    nw := case cat when 'bala' then pw.g_bala when 'blitz' then pw.g_blitz when 'rapidas' then pw.g_rapidas else pw.g_corr end;
    nb := case cat when 'bala' then pb.g_bala when 'blitz' then pb.g_blitz when 'rapidas' then pb.g_rapidas else pb.g_corr end;
    dw := _elo_delta(rw, rb, sw, nw);
    db := _elo_delta(rb, rw, 1 - sw, nb);
    perform _apply_online(g.white, cat, dw, sw);
    perform _apply_online(g.black, cat, db, 1 - sw);
  end if;
  -- descontar el tiempo del que tenía el turno
  if g.mode = 'online' and g.base_ms is not null and coalesce(array_length(g.sans, 1), 0) >= 1 then
    if coalesce(array_length(g.sans, 1), 0) % 2 = 0 then
      g.white_ms := greatest(0, g.white_ms - (extract(epoch from (now() - g.last_move_at)) * 1000)::int);
    else
      g.black_ms := greatest(0, g.black_ms - (extract(epoch from (now() - g.last_move_at)) * 1000)::int);
    end if;
  end if;
  update games set status = 'finished', result = p_result, reason = p_reason, rated = v_rated,
    white_delta = case when v_rated then dw end, black_delta = case when v_rated then db end,
    white_ms = g.white_ms, black_ms = g.black_ms,
    draw_offer = null, ended_at = now(), updated_at = now()
   where id = p_game;
end $$;

-- el cliente informa el fin de la partida. Se verifica lo que el servidor puede verificar.
-- p_reason: mate | stalemate | repetition | insufficient | fifty | resign | time | abort
create or replace function public.finish_game(p_game uuid, p_result text, p_reason text,
                                              p_opening_eco text default null, p_opening_name text default null)
returns public.games
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); g public.games; n int; turn text; left_ms int; myc text; res text := p_result;
begin
  select * into g from games where id = p_game for update;
  if not found or me not in (g.white, g.black) then raise exception 'Partida no encontrada'; end if;
  if g.status <> 'active' then return g; end if;
  n := coalesce(array_length(g.sans, 1), 0);
  turn := case when n % 2 = 0 then 'w' else 'b' end;
  myc := case when me = g.white then 'w' else 'b' end;

  if p_reason = 'resign' then
    res := case when myc = 'w' then '0-1' else '1-0' end;
  elsif p_reason = 'abort' then
    if n >= 2 then raise exception 'Ya no se puede anular: abandona'; end if;
    res := '1/2-1/2';
  elsif p_reason = 'time' then
    if g.mode = 'corr' then
      if now() < g.last_move_at + make_interval(days => g.corr_days) then raise exception 'Aún no vence el plazo'; end if;
    else
      if g.base_ms is null or n < 1 then raise exception 'Sin reloj'; end if;
      left_ms := case when turn = 'w' then g.white_ms else g.black_ms end
                 - greatest((extract(epoch from (now() - g.last_move_at)) * 1000)::int - 250, 0);  -- misma compensación que server_move
      if left_ms > 0 then raise exception 'Al rival aún le queda tiempo' using errcode = 'P0003'; end if;
    end if;
    res := case when turn = 'w' then '0-1' else '1-0' end;
    if p_result = '1/2-1/2' then res := '1/2-1/2'; end if;  -- sin material para dar mate
  elsif p_reason in ('mate', 'stalemate', 'repetition', 'insufficient', 'fifty') then
    return g;  -- estos finales los decide el servidor al registrar la jugada
  else
    raise exception 'Motivo inválido';
  end if;

  update games set opening_eco = coalesce(p_opening_eco, opening_eco), opening_name = coalesce(p_opening_name, opening_name)
   where id = p_game;
  perform _finish(p_game, res, p_reason, p_reason <> 'abort');
  select * into g from games where id = p_game;
  return g;
end $$;

create or replace function public.offer_draw(p_game uuid) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); g public.games;
begin
  select * into g from games where id = p_game for update;
  if not found or me not in (g.white, g.black) or g.status <> 'active' then return; end if;
  if g.draw_offer is not null and g.draw_offer <> me then   -- el otro ya ofreció: tablas
    perform _finish(p_game, '1/2-1/2', 'agreement', true);
  else
    update games set draw_offer = me, updated_at = now() where id = p_game;
  end if;
end $$;

create or replace function public.answer_draw(p_game uuid, p_accept boolean) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); g public.games;
begin
  select * into g from games where id = p_game for update;
  if not found or me not in (g.white, g.black) or g.status <> 'active' then return; end if;
  if g.draw_offer is null or g.draw_offer = me then return; end if;
  if p_accept then perform _finish(p_game, '1/2-1/2', 'agreement', true);
  else update games set draw_offer = null, updated_at = now() where id = p_game; end if;
end $$;

-- revancha: si ambos la piden, se crea la nueva partida con colores invertidos
create or replace function public.offer_rematch(p_game uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); g public.games; gid uuid;
begin
  select * into g from games where id = p_game for update;
  if not found or me not in (g.white, g.black) or g.status <> 'finished' then raise exception 'No disponible'; end if;
  if g.rematch_game is not null then return g.rematch_game; end if;
  if g.rematch_offer is not null and g.rematch_offer <> me then
    gid := _new_game(g.black, g.white, g.tc, g.mode);
    update games set rematch_game = gid, updated_at = now() where id = p_game;
    return gid;
  end if;
  update games set rematch_offer = me, updated_at = now() where id = p_game;
  return null;
end $$;

-- ---------------------------------------------------------------- partidas vs bot
create or replace function public.record_bot_game(
  p_sans text[], p_result text, p_reason text, p_color text, p_level int, p_level_elo int, p_tc text,
  p_opening_eco text, p_opening_name text, p_pgn text, p_client_id text default null)
returns public.games
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); p public.profiles; g public.games; score numeric; d int := 0; v_rated boolean;
        cat text := _tc_cat(p_tc); r int; n int;
begin
  if p_result not in ('1-0', '0-1', '1/2-1/2') or p_color not in ('w', 'b') then raise exception 'Datos inválidos'; end if;
  if p_level not between 1 and 10 or p_level_elo not between 100 and 3500 then raise exception 'Nivel inválido'; end if;
  if p_client_id is not null then  -- reintento: ya registrada
    select * into g from games where owner = me and client_id = p_client_id;
    if found then return g; end if;
  end if;
  select * into p from profiles where id = me for update;
  r := case cat when 'bala' then p.b_bala when 'blitz' then p.b_blitz when 'rapidas' then p.b_rapidas else p.b_corr end;
  n := case cat when 'bala' then p.bg_bala when 'blitz' then p.bg_blitz when 'rapidas' then p.bg_rapidas else p.bg_corr end;
  score := case when p_result = '1/2-1/2' then 0.5 when (p_result = '1-0') = (p_color = 'w') then 1 else 0 end;
  v_rated := coalesce(array_length(p_sans, 1), 0) >= 4 or p_reason = 'Jaque mate';
  if v_rated then
    d := _elo_delta(r, p_level_elo, score, n);
    update profiles set
      b_bala    = case when cat = 'bala'    then greatest(100, b_bala + d)    else b_bala end,
      b_blitz   = case when cat = 'blitz'   then greatest(100, b_blitz + d)   else b_blitz end,
      b_rapidas = case when cat = 'rapidas' then greatest(100, b_rapidas + d) else b_rapidas end,
      b_corr    = case when cat = 'corr'    then greatest(100, b_corr + d)    else b_corr end,
      bg_bala = bg_bala + (cat = 'bala')::int, bg_blitz = bg_blitz + (cat = 'blitz')::int,
      bg_rapidas = bg_rapidas + (cat = 'rapidas')::int, bg_corr = bg_corr + (cat = 'corr')::int,
      bot_games = bot_games + 1,
      bot_w = bot_w + (score = 1)::int, bot_d = bot_d + (score = 0.5)::int, bot_l = bot_l + (score = 0)::int
     where id = me;
  end if;
  insert into games (mode, owner, white, black, level, tc, sans, status, result, reason, rated,
                     white_rating, black_rating, white_delta, black_delta, opening_eco, opening_name, pgn, ended_at, client_id)
  values ('bot', me, case when p_color = 'w' then me end, case when p_color = 'b' then me end, p_level, p_tc, p_sans,
          'finished', p_result, p_reason, v_rated,
          case when p_color = 'w' then r else p_level_elo end,
          case when p_color = 'b' then r else p_level_elo end,
          case when p_color = 'w' and v_rated then d end, case when p_color = 'b' and v_rated then d end,
          p_opening_eco, p_opening_name, left(p_pgn, 20000), now(), p_client_id)
  returning * into g;
  return g;
end $$;

-- subir partidas jugadas antes de tener cuenta (sin afectar el rating)
create or replace function public.import_bot_game(
  p_sans text[], p_result text, p_reason text, p_color text, p_level int, p_tc text,
  p_opening_eco text, p_opening_name text, p_pgn text, p_client_id text, p_played_at timestamptz)
returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me();
begin
  if p_result not in ('1-0', '0-1', '1/2-1/2') or p_color not in ('w', 'b') then return; end if;
  insert into games (mode, owner, white, black, level, tc, sans, status, result, reason, rated,
                     opening_eco, opening_name, pgn, created_at, ended_at, client_id)
  values ('bot', me, case when p_color = 'w' then me end, case when p_color = 'b' then me end, p_level, p_tc, p_sans,
          'finished', p_result, p_reason, false, p_opening_eco, p_opening_name, left(p_pgn, 20000),
          least(coalesce(p_played_at, now()), now()), least(coalesce(p_played_at, now()), now()), p_client_id)
  on conflict do nothing;
end $$;

-- guardar el análisis de una partida propia (para no recalcularlo)
create or replace function public.save_analysis(p_game uuid, p_analysis jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me();
begin
  if pg_column_size(p_analysis) > 200000 then raise exception 'Análisis demasiado grande'; end if;
  update games set analysis = p_analysis where id = p_game and me in (white, black, owner);
end $$;


-- nombre de la apertura (si la partida terminó sin que nadie lo informara)
create or replace function public.set_opening(p_game uuid, p_eco text, p_name text) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me();
begin
  update games set opening_eco = left(p_eco, 3), opening_name = left(p_name, 120)
   where id = p_game and me in (white, black, owner) and opening_name is null;
end $$;

-- ---------------------------------------------------------------- lecturas
create or replace function public.my_profile() returns public.profiles
language sql stable security definer set search_path = public as $$
  select * from profiles where id = auth.uid()
$$;

drop function if exists public.get_profiles(uuid[]);
create or replace function public.get_profiles(p_ids uuid[])
returns table (id uuid, username text, display_name text, avatar_url text, r_bala int, r_blitz int, r_rapidas int, r_corr int)
language sql stable security definer set search_path = public as $$
  select id, username, display_name, avatar_url, r_bala, r_blitz, r_rapidas, r_corr from profiles where id = any(p_ids)
$$;

-- estadísticas por tipo (bot / online) y categoría de ritmo; partidas anuladas no cuentan
create or replace function public.my_stats()
returns table (kind text, cat text, games int, w int, d int, l int, opp_avg int, best int, last_rating int)
language sql stable security definer set search_path = public as $$
  with mine as (
    select g.mode, g.tc, g.rated, g.created_at,
           case when g.result = '1/2-1/2' then 0.5 when (g.result = '1-0') = (g.white is not distinct from auth.uid()) then 1 else 0 end as score,
           case when g.white is not distinct from auth.uid() then g.black_rating else g.white_rating end as opp_r,
           case when g.white is not distinct from auth.uid() then g.white_rating + coalesce(g.white_delta, 0) else g.black_rating + coalesce(g.black_delta, 0) end as after_r
      from games g
     where auth.uid() in (g.white, g.black) and g.status = 'finished' and coalesce(g.reason, '') <> 'abort'
  )
  select case when mode = 'bot' then 'bot' else 'online' end, _tc_cat(tc), count(*)::int,
         count(*) filter (where score = 1)::int, count(*) filter (where score = 0.5)::int, count(*) filter (where score = 0)::int,
         round(avg(opp_r))::int, max(after_r) filter (where rated)::int,
         (array_agg(after_r order by created_at desc) filter (where rated))[1]
    from mine group by 1, 2
$$;

create or replace function public.get_game(p_id uuid) returns public.games
language sql stable security definer set search_path = public as $$
  select * from games where id = p_id and auth.uid() in (white, black, owner)
$$;

create or replace function public.my_games(p_limit int default 60, p_before timestamptz default null)
returns setof public.games
language sql stable security definer set search_path = public as $$
  select * from games
   where auth.uid() in (white, black, owner) and status = 'finished'
     and (p_before is null or created_at < p_before)
   order by created_at desc limit least(p_limit, 500)
$$;

create or replace function public.my_active_games() returns setof public.games
language sql stable security definer set search_path = public as $$
  select * from games where auth.uid() in (white, black) and status = 'active' order by updated_at desc
$$;

create or replace function public.my_challenges()
returns table (id uuid, from_id uuid, to_id uuid, code text, tc text, color text, status text, game_id uuid,
               created_at timestamptz, from_username text, to_username text, incoming boolean)
language sql stable security definer set search_path = public as $$
  select c.id, c.from_id, c.to_id, c.code, c.tc, c.color, c.status, c.game_id, c.created_at,
         pf.username, pt.username, c.to_id = auth.uid()
    from challenges c
    join profiles pf on pf.id = c.from_id
    left join profiles pt on pt.id = c.to_id
   where auth.uid() in (c.from_id, c.to_id) and c.status = 'open' and c.created_at > now() - interval '7 days'
   order by c.created_at desc
$$;

-- hora del servidor (para sincronizar los relojes)
create or replace function public.server_time() returns timestamptz language sql stable as $$ select now() $$;

-- ---------------------------------------------------------------- búsqueda de rival
create table if not exists public.seeks (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  tc text not null,
  rating int not null,
  game_id uuid,                                   -- partida creada por quien lo encontró
  created_at timestamptz not null default now(),
  last_seen timestamptz not null default now()
);
alter table public.seeks enable row level security;   -- sin políticas: solo vía funciones
revoke all on public.seeks from anon, authenticated;

-- Busca rival del mismo ritmo y rating parecido (la ventana crece con la espera).
-- Devuelve el id de la partida si hay emparejamiento; null si quedas esperando (volver a llamar cada ~3 s).
create or replace function public.find_match(p_tc text) returns uuid
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); mine public.seeks; opp public.seeks; r int; waited int; gid uuid; w uuid; b uuid;
begin
  if p_tc not in ('1+0', '1+1', '2+1', '3+0', '3+2', '5+0', '5+3', '10+0', '10+5', '15+10', '30+0') then raise exception 'Ritmo no disponible para búsqueda'; end if;
  select * into mine from seeks where user_id = me for update;
  if found and mine.game_id is not null then          -- otro jugador ya me encontró
    delete from seeks where user_id = me;
    return mine.game_id;
  end if;
  r := _rating(me, _tc_cat(p_tc));
  waited := coalesce(extract(epoch from now() - mine.created_at)::int, 0);
  select * into opp from seeks s
   where s.user_id <> me and s.tc = p_tc and s.game_id is null and s.last_seen > now() - interval '15 seconds'
     and abs(s.rating - r) <= 150 + 10 * greatest(waited, extract(epoch from now() - s.created_at)::int)
   order by s.created_at
   limit 1 for update skip locked;
  if found then
    if random() < 0.5 then w := me; b := opp.user_id; else w := opp.user_id; b := me; end if;
    gid := _new_game(w, b, p_tc, 'online');
    update seeks set game_id = gid where user_id = opp.user_id;
    delete from seeks where user_id = me;
    return gid;
  end if;
  insert into seeks (user_id, tc, rating) values (me, p_tc, r)
  on conflict (user_id) do update set rating = excluded.rating, last_seen = now(),
    created_at = case when seeks.tc <> excluded.tc then now() else seeks.created_at end, tc = excluded.tc;
  return null;
end $$;

create or replace function public.cancel_seek() returns uuid
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); gid uuid;
begin
  delete from seeks where user_id = me returning game_id into gid;
  return gid;   -- si justo te encontraron, devuelve la partida
end $$;

-- cuántos jugadores buscan ahora, por ritmo
create or replace function public.seek_counts() returns table (tc text, n int)
language sql stable security definer set search_path = public as $$
  select tc, count(*)::int from seeks where game_id is null and user_id <> auth.uid() and last_seen > now() - interval '15 seconds' group by tc
$$;

-- ---------------------------------------------------------------- problemas (puzzles)
alter table public.profiles add column if not exists pz_r int not null default 1200,
  add column if not exists pz_g int not null default 0, add column if not exists pz_ok int not null default 0,
  add column if not exists pz_best_run int not null default 0;
create table if not exists public.puzzle_attempts (
  user_id uuid not null references public.profiles(id) on delete cascade,
  puzzle_id text not null check (length(puzzle_id) <= 40),
  ok boolean not null,
  rating_before int, delta int,
  created_at timestamptz not null default now(),
  primary key (user_id, puzzle_id)
);
alter table public.puzzle_attempts enable row level security;
drop policy if exists puzzle_attempts_read on public.puzzle_attempts;
create policy puzzle_attempts_read on public.puzzle_attempts for select to authenticated using ((select auth.uid()) = user_id);

-- registra el primer intento de un problema (los siguientes no cambian el rating)
create or replace function public.record_puzzle(p_id text, p_rating int, p_ok boolean)
returns json language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); p public.profiles; d int := 0; n int;
begin
  if p_rating not between 300 and 3200 then raise exception 'Rating de problema inválido'; end if;
  select count(*) into n from puzzle_attempts where user_id = me and created_at > now() - interval '1 hour';
  if n >= 300 then raise exception 'Demasiados problemas seguidos: descansa un rato'; end if;
  select * into p from profiles where id = me for update;
  if exists (select 1 from puzzle_attempts where user_id = me and puzzle_id = p_id) then
    return json_build_object('rating', p.pz_r, 'delta', 0, 'first', false);
  end if;
  d := _elo_delta(p.pz_r, p_rating, case when p_ok then 1 else 0 end, p.pz_g);
  insert into puzzle_attempts (user_id, puzzle_id, ok, rating_before, delta) values (me, p_id, p_ok, p.pz_r, d);
  update profiles set pz_r = greatest(100, pz_r + d), pz_g = pz_g + 1, pz_ok = pz_ok + p_ok::int where id = me;
  return json_build_object('rating', greatest(100, p.pz_r + d), 'delta', d, 'first', true);
end $$;

create or replace function public.record_puzzle_run(p_score int) returns int
language sql security definer set search_path = public as $$
  update profiles set pz_best_run = greatest(pz_best_run, least(p_score, 500)) where id = auth.uid() returning pz_best_run
$$;

-- problemas ya intentados y días con problemas resueltos (hora de Chile), para la racha
create or replace function public.my_puzzles()
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'ids', coalesce((select json_agg(puzzle_id) from puzzle_attempts where user_id = auth.uid()), '[]'),
    'days', coalesce((select json_agg(d order by d desc) from (
      select distinct (created_at at time zone 'America/Santiago')::date d from puzzle_attempts
       where user_id = auth.uid() and ok and created_at > now() - interval '400 days') x), '[]'))
$$;

-- ---------------------------------------------------------------- notificaciones push
create table if not exists public.push_subs (
  endpoint text primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
create index if not exists push_subs_user on public.push_subs (user_id);
alter table public.push_subs enable row level security;
revoke all on public.push_subs from anon, authenticated;

-- claves del servidor (las genera y usa solo la función «notificar»; nadie más puede leerlas)
create table if not exists public.app_secrets (k text primary key, v text not null);
alter table public.app_secrets enable row level security;
revoke all on public.app_secrets from anon, authenticated;

create or replace function public.save_push_sub(p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me();
begin
  if length(p_endpoint) > 1000 or p_endpoint !~ '^https://' then raise exception 'Suscripción inválida'; end if;
  if (select count(*) from push_subs where user_id = me) >= 10 then
    delete from push_subs where endpoint = (select endpoint from push_subs where user_id = me order by created_at limit 1);
  end if;
  insert into push_subs (endpoint, user_id, p256dh, auth) values (p_endpoint, me, p_p256dh, p_auth)
  on conflict (endpoint) do update set user_id = me, p256dh = excluded.p256dh, auth = excluded.auth;
end $$;

create or replace function public.delete_push_sub(p_endpoint text) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me();
begin
  delete from push_subs where endpoint = p_endpoint and user_id = me;
end $$;

-- ---------------------------------------------------------------- borrar la cuenta
-- Borra al usuario y todo lo suyo. Las partidas online quedan para el rival, sin tu nombre.
-- (El respaldo de Chess Learning en Storage lo borra la app antes de llamar a esta función.)
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = public, auth as $$
declare me uuid := _require_me();
begin
  delete from games where owner = me;
  delete from auth.users where id = me;  -- perfil, amistades y desafíos se borran en cascada
end $$;

-- ---------------------------------------------------------------- mantener activo el proyecto
-- Lo llama un GitHub Action una vez por semana para que el plan gratuito no pause el proyecto.
create or replace function public.ping() returns text language sql stable as $$ select 'ok' $$;

-- ---------------------------------------------------------------- acceso del servidor (Edge Functions)
-- El proyecto no da acceso automático a tablas nuevas: el rol del servidor lo recibe aquí.
grant usage on schema public to service_role;
grant select, insert, update, delete on all tables in schema public to service_role;

-- ---------------------------------------------------------------- permisos de funciones
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in (
              'set_username', 'send_friend_request', 'respond_friend_request', 'remove_friend', 'my_friends', 'friends_ranking',
              'create_challenge', 'accept_challenge', 'decline_challenge', 'finish_game', 'offer_draw', 'delete_my_account',
              'find_match', 'cancel_seek', 'seek_counts', 'save_push_sub', 'delete_push_sub',
              'answer_draw', 'offer_rematch', 'record_bot_game', 'import_bot_game', 'save_analysis',
              'set_opening', 'my_profile', 'my_stats', 'record_puzzle', 'record_puzzle_run', 'my_puzzles', 'get_profiles', 'get_game', 'my_games', 'my_active_games', 'my_challenges', 'server_time')
  loop
    execute format('revoke all on function %s from public, anon', f.sig);
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('_new_game', '_finish', '_apply_online', '_rating', '_tc_cat', 'handle_new_user', 'server_move')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
  -- solo el servidor registra jugadas
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = 'server_move'
  loop
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = 'ping'
  loop
    execute format('grant execute on function %s to anon, authenticated', f.sig);
  end loop;
end $$;

-- ---------------------------------------------------------------- tiempo real
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table public.games; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.challenges; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.friendships; exception when duplicate_object then null; end;
  end if;
end $$;
alter table public.games replica identity full;
alter table public.challenges replica identity full;
alter table public.friendships replica identity full;

-- ---------------------------------------------------------------- respaldo de Chess Learning (Storage)
insert into storage.buckets (id, name, public) values ('chess-learning', 'chess-learning', false)
on conflict (id) do nothing;

drop policy if exists cl_own_read on storage.objects;
create policy cl_own_read on storage.objects for select to authenticated
  using (bucket_id = 'chess-learning' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists cl_own_insert on storage.objects;
create policy cl_own_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'chess-learning' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists cl_own_update on storage.objects;
create policy cl_own_update on storage.objects for update to authenticated
  using (bucket_id = 'chess-learning' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists cl_own_delete on storage.objects;
create policy cl_own_delete on storage.objects for delete to authenticated
  using (bucket_id = 'chess-learning' and (storage.foldername(name))[1] = auth.uid()::text);

-- ── Ajustes sugeridos por los asesores de Supabase (dic-2026) ──
do $$ declare r record; begin
  for r in select p.oid::regprocedure as f from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in ('server_time','_require_me','_elo_delta','_parse_tc','ping')
  loop execute format('alter function %s set search_path = public, pg_temp', r.f); end loop;
end $$;
alter policy challenges_read on public.challenges using ((select auth.uid()) = from_id or (select auth.uid()) = to_id);
alter policy friendships_read on public.friendships using ((select auth.uid()) = a or (select auth.uid()) = b);
alter policy games_read on public.games using ((select auth.uid()) = white or (select auth.uid()) = black or (select auth.uid()) = owner);
create index if not exists challenges_game_id_idx on public.challenges(game_id);
create index if not exists friendships_b_idx on public.friendships(b);
create index if not exists friendships_requested_by_idx on public.friendships(requested_by);
