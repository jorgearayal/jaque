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
  if length(base) < 3 or public._reserved_name(base) then base := 'jugador'; end if;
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
  if _reserved_name(p_username) then raise exception 'Ese nombre está reservado' using errcode = 'P0001'; end if;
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
  if _blocked(me, other) then raise exception 'No es posible enviar la solicitud' using errcode = 'P0001'; end if;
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
    if _blocked(me, other) then raise exception 'No es posible desafiar a ese usuario' using errcode = 'P0001'; end if;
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
  if _blocked(me, c.from_id) then raise exception 'El desafío ya no está disponible'; end if;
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
     and not _blocked(me, s.user_id)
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

-- ================================================================ torneos, chat y espectadores
-- ---------------------------------------------------------------- amistad (ayuda)
create or replace function public._is_friend(p_a uuid, p_b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from friendships where status = 'accepted' and a = least(p_a, p_b) and b = greatest(p_a, p_b))
$$;

-- ---------------------------------------------------------------- espectadores: amigos pueden ver partidas en curso
drop policy if exists games_watch on public.games;
create policy games_watch on public.games for select to authenticated
  using (status = 'active' and mode in ('online', 'corr')
         and (_is_friend((select auth.uid()), white) or _is_friend((select auth.uid()), black)));

create or replace function public.get_game(p_id uuid) returns public.games
language sql stable security definer set search_path = public as $$
  select * from games where id = p_id and (auth.uid() in (white, black, owner)
    or (mode in ('online', 'corr') and (_is_friend(auth.uid(), white) or _is_friend(auth.uid(), black))))
$$;

create or replace function public.friends_live_games()
returns table (id uuid, white uuid, black uuid, white_name text, black_name text, tc text, mode text, plies int,
               white_rating int, black_rating int, updated_at timestamptz)
language sql stable security definer set search_path = public as $$
  select g.id, g.white, g.black, pw.username, pb.username, g.tc, g.mode, coalesce(array_length(g.sans, 1), 0),
         g.white_rating, g.black_rating, g.updated_at
    from games g join profiles pw on pw.id = g.white join profiles pb on pb.id = g.black
   where g.status = 'active' and g.mode in ('online', 'corr') and auth.uid() not in (g.white, g.black)
     and (_is_friend(auth.uid(), g.white) or _is_friend(auth.uid(), g.black))
   order by (g.mode = 'online') desc, g.updated_at desc
   limit 30
$$;

-- ---------------------------------------------------------------- chat de partida
create table if not exists public.game_chat (
  id bigint generated always as identity primary key,
  game_id uuid not null references public.games(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  text text not null check (length(text) between 1 and 80),
  created_at timestamptz not null default now()
);
create index if not exists game_chat_game on public.game_chat (game_id, id);
create index if not exists game_chat_user on public.game_chat (user_id, created_at);
alter table public.game_chat enable row level security;
drop policy if exists game_chat_read on public.game_chat;
create policy game_chat_read on public.game_chat for select to authenticated
  using (exists (select 1 from games g where g.id = game_id and (select auth.uid()) in (g.white, g.black)));
grant select on public.game_chat to authenticated;
grant select, insert, update, delete on public.game_chat to service_role;

-- reacciones rápidas con cualquiera; texto libre solo entre amigos
create or replace function public.send_chat(p_game uuid, p_text text) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); g public.games; other uuid; n int; t text := btrim(p_text);
begin
  select * into g from games where id = p_game;
  if not found or me not in (g.white, g.black) then raise exception 'Partida no encontrada'; end if;
  if t is null or length(t) = 0 or length(t) > 80 then raise exception 'Mensaje inválido'; end if;
  other := case when me = g.white then g.black else g.white end;
  if _blocked(me, other) then raise exception 'No puedes enviar mensajes a este usuario' using errcode = 'P0001'; end if;
  if t not in ('👍', '😮', '😅', '🔥', '🤝', '¡Buena!', 'Gracias', 'Buena partida', 'Uf…', 'Revancha?') and not _is_friend(me, other) then
    raise exception 'Con rivales que no son tus amigos solo puedes usar reacciones' using errcode = 'P0001';
  end if;
  select count(*) into n from game_chat where user_id = me and created_at > now() - interval '1 minute';
  if n >= 12 then raise exception 'Vas muy rápido: espera un poco' using errcode = 'P0001'; end if;
  insert into game_chat (game_id, user_id, text) values (p_game, me, t);
end $$;

create or replace function public.get_chat(p_game uuid, p_after bigint default 0)
returns table (id bigint, user_id uuid, text text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select c.id, c.user_id, c.text, c.created_at from game_chat c join games g on g.id = c.game_id
   where c.game_id = p_game and c.id > coalesce(p_after, 0) and auth.uid() in (g.white, g.black)
   order by c.id limit 100
$$;

-- ---------------------------------------------------------------- torneos entre amigos
create table if not exists public.tournaments (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 3 and 40),
  kind text not null check (kind in ('arena', 'liga')),
  tc text not null,
  created_by uuid not null references public.profiles(id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz,
  status text not null default 'scheduled' check (status in ('scheduled', 'running', 'finished')),
  created_at timestamptz not null default now()
);
create table if not exists public.tournament_players (
  tid uuid not null references public.tournaments(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  joined boolean not null default false,
  paused boolean not null default false,
  score int not null default 0, games int not null default 0, wins int not null default 0, draws int not null default 0,
  streak int not null default 0,
  last_seen timestamptz, waiting_since timestamptz, last_opp uuid,
  primary key (tid, user_id)
);
create index if not exists tournament_players_user on public.tournament_players (user_id);
alter table public.games add column if not exists tournament_id uuid references public.tournaments(id) on delete set null;
create index if not exists games_tournament on public.games (tournament_id) where tournament_id is not null;
alter table public.tournaments enable row level security;
alter table public.tournament_players enable row level security;
grant select, insert, update, delete on public.tournaments, public.tournament_players to service_role;

create or replace function public.create_tournament(p_name text, p_kind text, p_tc text, p_start_min int, p_duration_min int, p_invite uuid[])
returns uuid language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); tid uuid; u uuid; n int;
begin
  if length(btrim(p_name)) not between 3 and 40 then raise exception 'El nombre debe tener entre 3 y 40 letras' using errcode = 'P0001'; end if;
  if p_kind = 'arena' and p_tc not in ('1+0', '1+1', '2+1', '3+0', '3+2', '5+0', '5+3', '10+0', '10+5', '15+10') then raise exception 'Ritmo inválido para arena' using errcode = 'P0001'; end if;
  if p_kind = 'liga' and p_tc not in ('corr-1', 'corr-3', 'corr-7') then raise exception 'Ritmo inválido para liga' using errcode = 'P0001'; end if;
  if p_kind not in ('arena', 'liga') then raise exception 'Tipo inválido'; end if;
  if p_start_min not between 0 and 2880 then raise exception 'Inicio inválido'; end if;
  if p_kind = 'arena' and p_duration_min not between 15 and 180 then raise exception 'Duración inválida'; end if;
  if coalesce(array_length(p_invite, 1), 0) not between 1 and 30 then raise exception 'Invita entre 1 y 30 amigos' using errcode = 'P0001'; end if;
  select count(*) into n from tournaments where created_by = me and created_at > now() - interval '1 day';
  if n >= 5 then raise exception 'Máximo 5 torneos por día' using errcode = 'P0001'; end if;
  insert into tournaments (name, kind, tc, created_by, starts_at, ends_at)
  values (btrim(p_name), p_kind, p_tc, me, now() + make_interval(mins => p_start_min),
          case when p_kind = 'arena' then now() + make_interval(mins => p_start_min + p_duration_min) end)
  returning id into tid;
  insert into tournament_players (tid, user_id, joined) values (tid, me, true);
  foreach u in array p_invite loop
    if u <> me and _is_friend(me, u) then insert into tournament_players (tid, user_id) values (tid, u) on conflict do nothing; end if;
  end loop;
  return tid;
end $$;

create or replace function public.join_tournament(p_tid uuid, p_join boolean) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); t public.tournaments;
begin
  select * into t from tournaments where id = p_tid;
  if not found or not exists (select 1 from tournament_players where tid = p_tid and user_id = me) then raise exception 'Torneo no encontrado'; end if;
  if t.status = 'finished' then raise exception 'El torneo terminó' using errcode = 'P0001'; end if;
  if t.kind = 'liga' and t.status <> 'scheduled' then raise exception 'La liga ya empezó' using errcode = 'P0001'; end if;
  update tournament_players set joined = joined or p_join, paused = not p_join, waiting_since = null
   where tid = p_tid and user_id = me;
end $$;

-- arranca/cierra según la hora; en ligas crea todas las partidas al empezar
create or replace function public._tour_advance(p_tid uuid) returns public.tournaments
language plpgsql security definer set search_path = public as $$
declare t public.tournaments; ps uuid[]; i int; j int; gid uuid;
begin
  select * into t from tournaments where id = p_tid for update;
  if t.status = 'scheduled' and now() >= t.starts_at then
    if t.kind = 'liga' then
      select array_agg(user_id order by user_id) into ps from tournament_players where tid = p_tid and joined and not paused;
      if coalesce(array_length(ps, 1), 0) < 2 then
        update tournaments set status = 'finished' where id = p_tid returning * into t;
        return t;
      end if;
      for i in 1 .. array_length(ps, 1) loop
        for j in i + 1 .. array_length(ps, 1) loop
          gid := _new_game(case when (i + j) % 2 = 0 then ps[i] else ps[j] end, case when (i + j) % 2 = 0 then ps[j] else ps[i] end, t.tc, 'corr');
          update games set tournament_id = p_tid where id = gid;
        end loop;
      end loop;
    end if;
    update tournaments set status = 'running' where id = p_tid returning * into t;
  end if;
  if t.status = 'running' and t.kind = 'arena' and now() >= t.ends_at then
    update tournaments set status = 'finished' where id = p_tid returning * into t;
  end if;
  return t;
end $$;

-- llamado cada pocos segundos por quien está en la pantalla del torneo: emparejamiento tipo arena
create or replace function public.tournament_tick(p_tid uuid) returns json
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); t public.tournaments; mine public.tournament_players; opp public.tournament_players; gid uuid; w uuid; b uuid;
begin
  select * into mine from tournament_players where tid = p_tid and user_id = me;
  if not found then raise exception 'Torneo no encontrado'; end if;
  t := _tour_advance(p_tid);
  update tournament_players set last_seen = now() where tid = p_tid and user_id = me;
  select id into gid from games where tournament_id = p_tid and status = 'active' and me in (white, black) and mode = 'online' limit 1;
  if gid is not null or t.kind <> 'arena' or t.status <> 'running' or not mine.joined or mine.paused then
    return json_build_object('status', t.status, 'game', gid);
  end if;
  select * into mine from tournament_players where tid = p_tid and user_id = me for update;
  if mine.waiting_since is null then update tournament_players set waiting_since = now() where tid = p_tid and user_id = me; mine.waiting_since := now(); end if;
  select tp.* into opp from tournament_players tp
   where tp.tid = p_tid and tp.user_id <> me and tp.joined and not tp.paused and tp.waiting_since is not null
     and tp.last_seen > now() - interval '12 seconds'
     and not exists (select 1 from games g where g.tournament_id = p_tid and g.status = 'active' and tp.user_id in (g.white, g.black))
     and (tp.user_id is distinct from mine.last_opp or now() - mine.waiting_since > interval '12 seconds')
   order by abs(tp.score - mine.score), tp.waiting_since
   limit 1 for update skip locked;
  if not found then return json_build_object('status', t.status, 'game', null); end if;
  if random() < 0.5 then w := me; b := opp.user_id; else w := opp.user_id; b := me; end if;
  gid := _new_game(w, b, t.tc, 'online');
  update games set tournament_id = p_tid where id = gid;
  update tournament_players set waiting_since = null, last_opp = case when user_id = me then opp.user_id else me end
   where tid = p_tid and user_id in (me, opp.user_id);
  return json_build_object('status', t.status, 'game', gid);
end $$;

-- puntos al terminar una partida de torneo (arena: 2/1/0 y doble con racha de 2 victorias; liga: 2/1/0 = 1/½/0)
create or replace function public._tour_on_finish() returns trigger
language plpgsql security definer set search_path = public as $$
declare t public.tournaments; sw numeric; u uuid; s numeric; st int;
begin
  if new.tournament_id is null or new.status <> 'finished' or old.status = 'finished' or new.reason = 'abort' then return new; end if;
  select * into t from tournaments where id = new.tournament_id;
  sw := case new.result when '1-0' then 1 when '0-1' then 0 else 0.5 end;
  foreach u in array array[new.white, new.black] loop
    s := case when u = new.white then sw else 1 - sw end;
    select streak into st from tournament_players where tid = t.id and user_id = u;
    update tournament_players set
      score = score + (case s when 1 then 2 when 0.5 then 1 else 0 end) * (case when t.kind = 'arena' and st >= 2 then 2 else 1 end),
      games = games + 1, wins = wins + (s = 1)::int, draws = draws + (s = 0.5)::int,
      streak = case when s = 1 then streak + 1 else 0 end
     where tid = t.id and user_id = u;
  end loop;
  if t.kind = 'liga' and not exists (select 1 from games where tournament_id = t.id and status = 'active' and id <> new.id) then
    update tournaments set status = 'finished' where id = t.id;
  end if;
  return new;
end $$;
drop trigger if exists games_tour_finish on public.games;
create trigger games_tour_finish after update of status on public.games for each row execute function public._tour_on_finish();

create or replace function public.my_tournaments()
returns table (id uuid, name text, kind text, tc text, status text, starts_at timestamptz, ends_at timestamptz,
               created_by_name text, players int, joined boolean, paused boolean, my_score int, server_now timestamptz)
language sql stable security definer set search_path = public as $$
  select t.id, t.name, t.kind, t.tc,
         case when t.status = 'scheduled' and now() >= t.starts_at then 'running'
              when t.status = 'running' and t.kind = 'arena' and now() >= t.ends_at then 'finished' else t.status end,
         t.starts_at, t.ends_at, p.username,
         (select count(*)::int from tournament_players x where x.tid = t.id and x.joined), me.joined, me.paused, me.score, now()
    from tournament_players me join tournaments t on t.id = me.tid join profiles p on p.id = t.created_by
   where me.user_id = auth.uid() and (t.status <> 'finished' or t.created_at > now() - interval '14 days')
   order by (t.status = 'finished'), t.starts_at desc
   limit 30
$$;

create or replace function public.get_tournament(p_tid uuid) returns json
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); t public.tournaments;
begin
  if not exists (select 1 from tournament_players where tid = p_tid and user_id = me) then raise exception 'Torneo no encontrado'; end if;
  t := _tour_advance(p_tid);
  return json_build_object(
    't', json_build_object('id', t.id, 'name', t.name, 'kind', t.kind, 'tc', t.tc, 'status', t.status, 'starts_at', t.starts_at,
                           'ends_at', t.ends_at, 'created_by', t.created_by, 'now', now()),
    'players', (select coalesce(json_agg(json_build_object('id', tp.user_id, 'username', p.username, 'joined', tp.joined, 'paused', tp.paused,
                  'score', tp.score, 'games', tp.games, 'wins', tp.wins, 'draws', tp.draws, 'streak', tp.streak,
                  'online', tp.last_seen > now() - interval '15 seconds',
                  'playing', exists (select 1 from games g where g.tournament_id = t.id and g.status = 'active' and g.mode = 'online' and tp.user_id in (g.white, g.black)))
                  order by tp.joined desc, tp.score desc, tp.wins desc, p.username), '[]')
                from tournament_players tp join profiles p on p.id = tp.user_id where tp.tid = t.id),
    'games', (select coalesce(json_agg(json_build_object('id', g.id, 'white', g.white, 'black', g.black, 'status', g.status, 'result', g.result, 'reason', g.reason,
                'plies', coalesce(array_length(g.sans, 1), 0)) order by g.created_at desc), '[]')
              from (select * from games where tournament_id = t.id order by created_at desc limit 200) g));
end $$;

do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in
      ('get_game', 'friends_live_games', 'send_chat', 'get_chat', 'create_tournament', 'join_tournament', 'tournament_tick', 'my_tournaments', 'get_tournament') loop
    execute format('revoke all on function %s from public, anon', f.sig);
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
  for f in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('_tour_advance', '_tour_on_finish') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table public.game_chat; exception when duplicate_object then null; end;
  end if;
end $$;
revoke all on function public._is_friend(uuid, uuid) from public, anon;
grant execute on function public._is_friend(uuid, uuid) to authenticated;

-- ================================================================ endurecimiento de seguridad (dic-2026)
-- 1) Privacidad: el nombre completo y la foto de Google solo los ven el dueño y sus amigos.
--    La lista de perfiles muestra a cualquiera solo usuario y ratings.
revoke select on public.profiles from authenticated;
grant select (id, username, created_at, bot_games, bot_w, bot_d, bot_l, on_games, on_w, on_d, on_l,
              r_bala, r_blitz, r_rapidas, r_corr, g_bala, g_blitz, g_rapidas, g_corr, pz_r, pz_g, pz_ok, pz_best_run)
  on public.profiles to authenticated;

-- amistad del usuario actual con otro (no permite preguntar por amistades ajenas)
create or replace function public._friend_of_me(p_other uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from friendships where status = 'accepted'
                  and a = least(auth.uid(), p_other) and b = greatest(auth.uid(), p_other))
$$;
alter policy games_watch on public.games
  using (status = 'active' and mode in ('online', 'corr') and (_friend_of_me(white) or _friend_of_me(black)));
revoke all on function public._is_friend(uuid, uuid) from public, anon, authenticated;
revoke all on function public._friend_of_me(uuid) from public, anon;
grant execute on function public._friend_of_me(uuid) to authenticated;

create or replace function public.get_profiles(p_ids uuid[])
returns table (id uuid, username text, display_name text, avatar_url text, r_bala int, r_blitz int, r_rapidas int, r_corr int)
language sql stable security definer set search_path = public as $$
  select id, username,
         case when id = auth.uid() or _is_friend(auth.uid(), id) then display_name end,
         case when id = auth.uid() or _is_friend(auth.uid(), id) then avatar_url end,
         r_bala, r_blitz, r_rapidas, r_corr
    from profiles where id = any(p_ids[1:200])
$$;

-- 2a) Problemas: el rating sale de la lista oficial guardada en el servidor; ids inventados se rechazan
create table if not exists public.puzzles (id text primary key, rating int not null);
alter table public.puzzles enable row level security;
grant select, insert, update, delete on public.puzzles to service_role;
insert into public.puzzles (id, rating) values
('7145e917', 750),
('aed10e81', 770),
('d44c2669', 770),
('859eb0e3', 770),
('5a1c717d', 770),
('8cad6edb', 770),
('291f4001', 770),
('0786aa32', 770),
('de9b645d', 770),
('1e9d7f41', 770),
('002799d0', 770),
('c7855392', 850),
('85f72e61', 850),
('79b3453b', 880),
('ee117b50', 880),
('ae9a0907', 880),
('a608d41a', 880),
('a228d526', 880),
('77ffd8d2', 880),
('fab18aba', 880),
('09a97849', 880),
('c0a9c725', 880),
('2fd38cc6', 880),
('0b719fdd', 880),
('9fccc873', 880),
('03602a36', 880),
('794f5ca9', 880),
('e45b2d72', 880),
('46c8b10a', 880),
('1dfe9edb', 880),
('9428b49d', 880),
('82469964', 880),
('c2ebf3e8', 880),
('e3c17901', 880),
('ae3d98b7', 880),
('884cae5e', 880),
('063aadb3', 880),
('6704fcbb', 880),
('22bf95e9', 880),
('cd91c7bf', 880),
('dccefe1e', 880),
('c1ba1202', 880),
('51f1bb1a', 880),
('831779bf', 880),
('6b93afd3', 940),
('a52d70cb', 940),
('7d4a3ac0', 940),
('77823f24', 940),
('38000905', 940),
('2505db5f', 940),
('a727c19c', 940),
('03fe64d3', 940),
('ab06e193', 940),
('79caf26f', 940),
('0d6f3db6', 940),
('ae37df51', 940),
('15bc23b5', 940),
('9fd84f08', 940),
('bbd38062', 940),
('b541684f', 940),
('30faf1d8', 940),
('e96b33da', 940),
('a0bf90b9', 940),
('0384f03e', 940),
('0d9e96ef', 940),
('30d74bfc', 940),
('aed2a4e7', 960),
('7ac91f0c', 960),
('7c032c0c', 960),
('42498baf', 960),
('01a78eb4', 960),
('1c04922d', 1030),
('3cb04827', 1030),
('95b90c69', 1030),
('91f46836', 1030),
('f13e5443', 1030),
('3568a018', 1140),
('035853ae', 1140),
('ed5a23d9', 1140),
('5163683f', 1140),
('b4015a38', 1140),
('cfda1b9c', 1140),
('e31639d4', 1140),
('e6348bff', 1200),
('00c41a57', 1200),
('c43985c2', 1200),
('c9fec87b', 1200),
('1287f077', 1200),
('65d81258', 1200),
('e2daef5f', 1200),
('0f4bb446', 1200),
('dd56c24b', 1200),
('a796250e', 1220),
('3da8c21a', 1220),
('7bd9b02c', 1220),
('65fb0f13', 1230),
('634f1c76', 1270),
('29c8488a', 1270),
('85deb905', 1270),
('ee3fa8d4', 1270),
('93e8dde3', 1270),
('0bfd4e1a', 1270),
('b9caaf67', 1270),
('ae002a0f', 1270),
('15652200', 1270),
('a29d34fd', 1270),
('70e8d737', 1270),
('504f2bbd', 1270),
('ce930fb5', 1270),
('0827d03a', 1270),
('18899e8c', 1270),
('e220afb7', 1270),
('cd995b49', 1270),
('2d7819c3', 1270),
('1d15e579', 1270),
('5e2fdb09', 1270),
('5336e2b2', 1270),
('39cefeb2', 1270),
('27f4ed5c', 1270),
('08307be9', 1270),
('b00bdc5a', 1270),
('d595a649', 1270),
('fa308ebf', 1270),
('11310b8a', 1270),
('7d9c7971', 1270),
('0e509847', 1270),
('42f3fdcf', 1270),
('a30441fa', 1270),
('9dd9b811', 1270),
('9f33c49e', 1270),
('56e2424f', 1270),
('4578c9b5', 1270),
('b5196dc8', 1270),
('8bd1b6db', 1270),
('089079b9', 1270),
('033eb40b', 1270),
('dd68cc0c', 1270),
('c09efdb6', 1270),
('1df126e9', 1270),
('958aaa4b', 1270),
('f7bfb7fb', 1270),
('874db6ef', 1270),
('3f9e3419', 1270),
('dddcda8f', 1270),
('3842eacc', 1270),
('56214d0d', 1270),
('95bd51eb', 1270),
('ddd83f33', 1270),
('b7742332', 1270),
('c4175dd2', 1270),
('422a2562', 1270),
('6fa80606', 1270),
('d4a959a8', 1270),
('d634809c', 1270),
('2bb7c11b', 1270),
('1d038388', 1270),
('8ec2387b', 1270),
('88268dc9', 1270),
('2810cff7', 1270),
('27cc0ad0', 1270),
('57b7dfbf', 1270),
('be30c7c9', 1270),
('5b9083a7', 1270),
('b9c002df', 1270),
('0918bf0c', 1270),
('49fe1d17', 1270),
('11b5c05a', 1270),
('66428d75', 1290),
('2c2dfeaa', 1320),
('2d69f2ac', 1350),
('a3554f98', 1350),
('942b5f8b', 1400),
('7ce3632d', 1400),
('7336f117', 1400),
('fd3549c1', 1530),
('07f8eeaa', 1530),
('c248ba28', 1530),
('79ddb215', 1530),
('3b1c310a', 1530),
('8afc6026', 1530),
('ffa1e247', 1530),
('d1865431', 1530),
('e62508ea', 1530),
('ae3729aa', 1530),
('5678883f', 1530),
('fc12e487', 1530),
('fbe36606', 1530),
('c8a08bc3', 1530),
('69434070', 1530),
('462ede07', 1530),
('926c3539', 1530),
('fe266839', 1530),
('66fc7197', 1530),
('a4336c1d', 1530),
('d7f89722', 1530),
('505d9a63', 1550),
('c82e1d11', 1630),
('545083a0', 1660),
('73c2fa2e', 1720),
('9fc34669', 1740),
('980a9e45', 1790),
('21a504bd', 1790),
('f0c2658d', 1790),
('f5e90b0f', 1790),
('9039f698', 1790),
('04cd93e2', 1790),
('06a2e600', 1790),
('3ecf9e8c', 1790),
('30355b6d', 1790),
('4015ac58', 1790),
('1c5d432c', 1870),
('6c72dfa9', 2050),
('68a61dd9', 2050)
on conflict (id) do update set rating = excluded.rating;

create or replace function public.record_puzzle(p_id text, p_rating int, p_ok boolean)
returns json language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); p public.profiles; d int := 0; n int; pr int;
begin
  select rating into pr from puzzles where id = p_id;
  if pr is null then raise exception 'Problema desconocido' using errcode = 'P0001'; end if;
  select count(*) into n from puzzle_attempts where user_id = me and created_at > now() - interval '1 hour';
  if n >= 120 then raise exception 'Demasiados problemas seguidos: descansa un rato' using errcode = 'P0001'; end if;
  select * into p from profiles where id = me for update;
  if exists (select 1 from puzzle_attempts where user_id = me and puzzle_id = p_id) then
    return json_build_object('rating', p.pz_r, 'delta', 0, 'first', false);
  end if;
  d := _elo_delta(p.pz_r, pr, case when p_ok then 1 else 0 end, p.pz_g);
  insert into puzzle_attempts (user_id, puzzle_id, ok, rating_before, delta) values (me, p_id, p_ok, p.pz_r, d);
  update profiles set pz_r = greatest(100, pz_r + d), pz_g = pz_g + 1, pz_ok = pz_ok + p_ok::int where id = me;
  return json_build_object('rating', greatest(100, p.pz_r + d), 'delta', d, 'first', true);
end $$;

create or replace function public.record_puzzle_run(p_score int) returns int
language sql security definer set search_path = public as $$
  -- la racha no puede superar los problemas que existen
  update profiles set pz_best_run = greatest(pz_best_run, least(greatest(p_score, 0), (select count(*) from puzzles)::int))
   where id = auth.uid() returning pz_best_run
$$;

-- 2b) Partidas vs bot: validación de tamaños, ritmo y frecuencia
create or replace function public._check_bot_payload(p_sans text[], p_reason text, p_tc text, p_eco text, p_name text, p_pgn text, p_client_id text, p_level int)
returns void language plpgsql immutable set search_path = public, pg_temp as $$
begin
  if coalesce(array_length(p_sans, 1), 0) > 600 or length(array_to_string(p_sans, ' ')) > 6000 then raise exception 'Partida demasiado larga' using errcode = 'P0001'; end if;
  if exists (select 1 from unnest(p_sans) s where length(s) > 8) then raise exception 'Jugada inválida' using errcode = 'P0001'; end if;
  if length(p_reason) > 60 or length(p_eco) > 3 or length(p_name) > 120 or length(p_pgn) > 20000 or length(p_client_id) > 64 then
    raise exception 'Datos demasiado largos' using errcode = 'P0001'; end if;
  if p_level not between 1 and 10 then raise exception 'Nivel inválido'; end if;
  if p_tc <> 'none' and p_tc !~ '^\d{1,2}\+\d{1,2}$' then raise exception 'Ritmo inválido'; end if;
end $$;

create or replace function public.record_bot_game(
  p_sans text[], p_result text, p_reason text, p_color text, p_level int, p_level_elo int, p_tc text,
  p_opening_eco text, p_opening_name text, p_pgn text, p_client_id text default null)
returns public.games
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); p public.profiles; g public.games; score numeric; d int := 0; v_rated boolean;
        cat text; r int; n int; recent int;
begin
  if p_result not in ('1-0', '0-1', '1/2-1/2') or p_color not in ('w', 'b') then raise exception 'Datos inválidos'; end if;
  if p_level_elo not between 100 and 3500 then raise exception 'Nivel inválido'; end if;
  perform _check_bot_payload(p_sans, p_reason, p_tc, p_opening_eco, p_opening_name, p_pgn, p_client_id, p_level);
  if p_client_id is not null then
    select * into g from games where owner = me and client_id = p_client_id;
    if found then return g; end if;
  end if;
  select count(*) into recent from games where owner = me and mode = 'bot' and created_at > now() - interval '1 day';
  if recent >= 150 then raise exception 'Límite diario de partidas contra el bot alcanzado' using errcode = 'P0001'; end if;
  cat := _tc_cat(p_tc);
  select * into p from profiles where id = me for update;
  r := case cat when 'bala' then p.b_bala when 'blitz' then p.b_blitz when 'rapidas' then p.b_rapidas else p.b_corr end;
  n := case cat when 'bala' then p.bg_bala when 'blitz' then p.bg_blitz when 'rapidas' then p.bg_rapidas else p.bg_corr end;
  score := case when p_result = '1/2-1/2' then 0.5 when (p_result = '1-0') = (p_color = 'w') then 1 else 0 end;
  -- con rating solo partidas de al menos 10 jugadas (o mate), y como máximo 40 al día
  v_rated := (coalesce(array_length(p_sans, 1), 0) >= 10 or p_reason = 'Jaque mate')
             and (select count(*) from games where owner = me and mode = 'bot' and rated and created_at > now() - interval '1 day') < 40;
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
          p_opening_eco, p_opening_name, p_pgn, now(), p_client_id)
  returning * into g;
  return g;
end $$;

create or replace function public.import_bot_game(
  p_sans text[], p_result text, p_reason text, p_color text, p_level int, p_tc text,
  p_opening_eco text, p_opening_name text, p_pgn text, p_client_id text, p_played_at timestamptz)
returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me();
begin
  if p_result not in ('1-0', '0-1', '1/2-1/2') or p_color not in ('w', 'b') then return; end if;
  perform _check_bot_payload(p_sans, p_reason, p_tc, p_opening_eco, p_opening_name, p_pgn, p_client_id, p_level);
  if (select count(*) from games where owner = me and mode = 'bot' and created_at > now() - interval '1 day') >= 600 then
    raise exception 'Límite diario de importación alcanzado' using errcode = 'P0001'; end if;
  insert into games (mode, owner, white, black, level, tc, sans, status, result, reason, rated,
                     opening_eco, opening_name, pgn, created_at, ended_at, client_id)
  values ('bot', me, case when p_color = 'w' then me end, case when p_color = 'b' then me end, p_level, p_tc, p_sans,
          'finished', p_result, p_reason, false, p_opening_eco, p_opening_name, p_pgn,
          greatest(least(coalesce(p_played_at, now()), now()), now() - interval '5 years'),
          greatest(least(coalesce(p_played_at, now()), now()), now() - interval '5 years'), p_client_id)
  on conflict do nothing;
end $$;

-- el nombre de apertura que ve el rival: solo letras, números y signos comunes
create or replace function public.set_opening(p_game uuid, p_eco text, p_name text) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me();
begin
  if p_eco !~ '^[A-E][0-9]{2}$' or p_name !~ '^[[:alnum:][:space:]''’:,.()/-]{1,100}$' then return; end if;
  update games set opening_eco = p_eco, opening_name = p_name
   where id = p_game and me in (white, black, owner) and opening_name is null;
end $$;

-- el ranking de amigos ya no muestra ratings vs bot (no se pueden verificar): se devuelven vacíos
create or replace function public.friends_ranking()
returns table (id uuid, username text, display_name text, avatar_url text,
               r_bala int, r_blitz int, r_rapidas int, r_corr int, g_bala int, g_blitz int, g_rapidas int, g_corr int,
               b_bala int, b_blitz int, b_rapidas int, b_corr int, bg_bala int, bg_blitz int, bg_rapidas int, bg_corr int,
               on_games int, on_w int, on_d int, on_l int, is_me boolean)
language sql stable security definer set search_path = public as $$
  select p.id, p.username, p.display_name, p.avatar_url, p.r_bala, p.r_blitz, p.r_rapidas, p.r_corr,
         p.g_bala, p.g_blitz, p.g_rapidas, p.g_corr, null::int, null::int, null::int, null::int, null::int, null::int, null::int, null::int,
         p.on_games, p.on_w, p.on_d, p.on_l, p.id = auth.uid()
    from profiles p
   where p.id = auth.uid()
      or p.id in (select case when f.a = auth.uid() then f.b else f.a end
                    from friendships f where auth.uid() in (f.a, f.b) and f.status = 'accepted')
   order by p.r_blitz desc
$$;

-- 3) Almacenamiento: solo el archivo de respaldo, en JSON y hasta 10 MB
update storage.buckets set file_size_limit = 10485760, allowed_mime_types = array['application/json'] where id = 'chess-learning';
alter policy cl_own_insert on storage.objects
  with check (bucket_id = 'chess-learning' and name = (auth.uid())::text || '/respaldo.json');

-- 4) Registro de avisos push, para limitar repeticiones (lo usa la función «notificar»)
create table if not exists public.push_log (
  sender uuid not null, receiver uuid not null, tag text not null,
  created_at timestamptz not null default now(),
  primary key (sender, receiver, tag)
);
create index if not exists push_log_pair on public.push_log (sender, receiver, created_at);
alter table public.push_log enable row level security;
grant select, insert, update, delete on public.push_log to service_role;

-- 5) Permisos sobrantes
revoke truncate, trigger, references on all tables in schema public from anon, authenticated;
alter default privileges in schema public revoke truncate, trigger, references on tables from anon, authenticated;

do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace
            and p.proname in ('get_profiles', 'record_puzzle', 'record_puzzle_run', 'record_bot_game', 'import_bot_game', 'set_opening', 'friends_ranking') loop
    execute format('revoke all on function %s from public, anon', f.sig);
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
  for f in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace
            and p.proname in ('_check_bot_payload', '_is_friend') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

-- ================================================================ bloqueos, nombres reservados y limpieza (dic-2026)
create table if not exists public.blocks (
  blocker uuid not null references public.profiles(id) on delete cascade,
  blocked uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker, blocked),
  check (blocker <> blocked)
);
create index if not exists blocks_blocked on public.blocks (blocked);
alter table public.blocks enable row level security;
grant select, insert, update, delete on public.blocks to service_role;

-- ¿alguno de los dos bloqueó al otro?
create or replace function public._blocked(p_a uuid, p_b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from blocks where (blocker = p_a and blocked = p_b) or (blocker = p_b and blocked = p_a))
$$;

create or replace function public._reserved_name(p text) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select lower(p) ~ '(admin|soporte|support|moderad|moderator|oficial|official|staff)'
      or lower(p) in ('jaque', 'jaqueapp', 'root', 'sistema', 'system', 'stockfish', 'anthropic', 'claude', 'chesslearning')
$$;

create or replace function public.block_user(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me();
begin
  if p_user = me or not exists (select 1 from profiles where id = p_user) then raise exception 'Usuario inválido'; end if;
  if (select count(*) from blocks where blocker = me) >= 500 then raise exception 'Demasiados bloqueos' using errcode = 'P0001'; end if;
  insert into blocks (blocker, blocked) values (me, p_user) on conflict do nothing;
  delete from friendships where a = least(me, p_user) and b = greatest(me, p_user);
  update challenges set status = case when from_id = me then 'cancelled' else 'declined' end
   where status = 'open' and ((from_id = me and to_id = p_user) or (from_id = p_user and to_id = me));
end $$;

create or replace function public.unblock_user(p_user uuid) returns void
language sql security definer set search_path = public as $$
  delete from blocks where blocker = auth.uid() and blocked = p_user
$$;

create or replace function public.my_blocks() returns table (id uuid, username text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select p.id, p.username, b.created_at from blocks b join profiles p on p.id = b.blocked
   where b.blocker = auth.uid() order by b.created_at desc
$$;

-- limpieza diaria: chats y registro de avisos de más de 30 días, búsquedas abandonadas
create or replace function public._cleanup() returns void
language sql security definer set search_path = public as $$
  delete from game_chat where created_at < now() - interval '30 days';
  delete from push_log where created_at < now() - interval '30 days';
  delete from seeks where last_seen < now() - interval '1 day';
$$;

do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace
            and p.proname in ('block_user', 'unblock_user', 'my_blocks') loop
    execute format('revoke all on function %s from public, anon', f.sig);
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
  for f in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace
            and p.proname in ('_blocked', '_reserved_name', '_cleanup') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

-- tarea diaria con pg_cron (solo en Supabase; en otros entornos se omite)
do $$ begin
  create extension if not exists pg_cron with schema pg_catalog;
  perform cron.unschedule(jobid) from cron.job where jobname = 'jaque-limpieza';
  perform cron.schedule('jaque-limpieza', '23 7 * * *', 'select public._cleanup()');
exception when others then raise notice 'pg_cron no disponible: %', sqlerrm;
end $$;
-- ================================================================ Chess960 online
-- Las partidas 960 no tienen rating (no se mezclan con el ajedrez normal).
alter table public.games add column if not exists variant text check (variant in ('960'));
alter table public.games add column if not exists start_fen text check (start_fen is null or length(start_fen) <= 100);
alter table public.challenges add column if not exists variant text check (variant in ('960'));
alter table public.challenges add column if not exists start_fen text check (start_fen is null or length(start_fen) <= 100);
grant select (variant, start_fen) on public.games to authenticated;

-- posición inicial 960 al azar (esquema estándar de numeración 0..959)
create or replace function public._fen960(p_n int default null) returns text
language plpgsql volatile set search_path = public as $$
declare n int := coalesce(p_n, floor(random() * 960)::int); r text[] := array_fill(''::text, array[8]);
        k int; f int[]; i int; krn text; back text := '';
begin
  k := n;
  r[2 * (k % 4) + 2] := 'b'; k := k / 4;
  r[2 * (k % 4) + 1] := 'b'; k := k / 4;
  f := array(select g from generate_series(1, 8) g where r[g] = '' order by g);
  r[f[(k % 6) + 1]] := 'q'; k := k / 6;
  krn := (array['nn---', 'n-n--', 'n--n-', 'n---n', '-nn--', '-n-n-', '-n--n', '--nn-', '--n-n', '---nn'])[k + 1];
  f := array(select g from generate_series(1, 8) g where r[g] = '' order by g);
  for i in 1..5 loop if substr(krn, i, 1) = 'n' then r[f[i]] := 'n'; end if; end loop;
  f := array(select g from generate_series(1, 8) g where r[g] = '' order by g);
  r[f[1]] := 'r'; r[f[2]] := 'k'; r[f[3]] := 'r';
  back := array_to_string(r, '');
  return back || '/pppppppp/8/8/8/8/PPPPPPPP/' || upper(back) || ' w KQkq - 0 1';
end $$;
revoke all on function public._fen960(int) from public, anon, authenticated;

-- desafío 960: mismas reglas que create_challenge; la posición la elige el servidor
create or replace function public.create_challenge960(p_to_username text, p_tc text, p_color text)
returns public.challenges language plpgsql security definer set search_path = public as $$
declare c public.challenges;
begin
  c := create_challenge(p_to_username, p_tc, p_color);
  update challenges set variant = '960', start_fen = _fen960() where id = c.id returning * into c;
  return c;
end $$;
revoke all on function public.create_challenge960(text, text, text) from public, anon;
grant execute on function public.create_challenge960(text, text, text) to authenticated;

create or replace function public.my_challenges_v2()
returns table(id uuid, from_id uuid, to_id uuid, code text, tc text, color text, status text, game_id uuid, created_at timestamptz,
              from_username text, to_username text, incoming boolean, variant text)
language sql stable security definer set search_path = public as $$
  select c.id, c.from_id, c.to_id, c.code, c.tc, c.color, c.status, c.game_id, c.created_at,
         pf.username, pt.username, c.to_id = auth.uid(), c.variant
    from challenges c
    join profiles pf on pf.id = c.from_id
    left join profiles pt on pt.id = c.to_id
   where auth.uid() in (c.from_id, c.to_id) and c.status = 'open' and c.created_at > now() - interval '7 days'
   order by c.created_at desc
$$;
revoke all on function public.my_challenges_v2() from public, anon;
grant execute on function public.my_challenges_v2() to authenticated;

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
    return c.game_id;
  end if;
  if c.status <> 'open' then raise exception 'El desafío ya no está disponible'; end if;
  if c.from_id = me then raise exception 'Es tu propio desafío: compártelo con un amigo'; end if;
  if c.to_id is not null and c.to_id <> me then raise exception 'Este desafío es para otra persona'; end if;
  if _blocked(me, c.from_id) then raise exception 'El desafío ya no está disponible'; end if;
  col := case when c.color = 'r' then (case when random() < 0.5 then 'w' else 'b' end) else c.color end;
  if col = 'w' then w := c.from_id; b := me; else w := me; b := c.from_id; end if;
  gid := _new_game(w, b, c.tc, case when c.tc like 'corr-%' then 'corr' else 'online' end);
  if c.variant is not null then
    update games set variant = c.variant, start_fen = c.start_fen, rated = false where id = gid;
  end if;
  update challenges set status = 'accepted', game_id = gid, to_id = coalesce(to_id, me) where id = c.id;
  return gid;
end $$;

create or replace function public.offer_rematch(p_game uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); g public.games; gid uuid;
begin
  select * into g from games where id = p_game for update;
  if not found or me not in (g.white, g.black) or g.status <> 'finished' then raise exception 'No disponible'; end if;
  if g.rematch_game is not null then return g.rematch_game; end if;
  if g.rematch_offer is not null and g.rematch_offer <> me then
    gid := _new_game(g.black, g.white, g.tc, g.mode);
    if g.variant is not null then   -- misma posición, colores cambiados
      update games set variant = g.variant, start_fen = g.start_fen, rated = false where id = gid;
    end if;
    update games set rematch_game = gid, updated_at = now() where id = p_game;
    return gid;
  end if;
  update games set rematch_offer = me, updated_at = now() where id = p_game;
  return null;
end $$;

-- las variantes no mueven el rating
create or replace function public._finish(p_game uuid, p_result text, p_reason text, p_rated boolean) returns void
language plpgsql security definer set search_path = public as $$
declare g public.games; pw public.profiles; pb public.profiles; sw numeric; dw int := 0; db int := 0; v_rated boolean;
        cat text; rw int; rb int; nw int; nb int;
begin
  select * into g from games where id = p_game for update;
  if g.status <> 'active' then return; end if;
  v_rated := p_rated and g.variant is null and coalesce(array_length(g.sans, 1), 0) >= 2 and g.white is not null and g.black is not null;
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

-- estadísticas por ritmo: solo ajedrez normal
create or replace function public.my_stats()
returns table(kind text, cat text, games integer, w integer, d integer, l integer, opp_avg integer, best integer, last_rating integer)
language sql stable security definer set search_path = public as $$
  with mine as (
    select g.mode, g.tc, g.rated, g.created_at,
           case when g.result = '1/2-1/2' then 0.5 when (g.result = '1-0') = (g.white is not distinct from auth.uid()) then 1 else 0 end as score,
           case when g.white is not distinct from auth.uid() then g.black_rating else g.white_rating end as opp_r,
           case when g.white is not distinct from auth.uid() then g.white_rating + coalesce(g.white_delta, 0) else g.black_rating + coalesce(g.black_delta, 0) end as after_r
      from games g
     where auth.uid() in (g.white, g.black) and g.status = 'finished' and coalesce(g.reason, '') <> 'abort' and g.variant is null
  )
  select case when mode = 'bot' then 'bot' else 'online' end, _tc_cat(tc), count(*)::int,
         count(*) filter (where score = 1)::int, count(*) filter (where score = 0.5)::int, count(*) filter (where score = 0)::int,
         round(avg(opp_r))::int, max(after_r) filter (where rated)::int,
         (array_agg(after_r order by created_at desc) filter (where rated))[1]
    from mine group by 1, 2
$$;
-- ================================================================ rating propio de Chess960
alter table public.profiles add column if not exists r_960 int not null default 1200;
alter table public.profiles add column if not exists g_960 int not null default 0;
alter table public.profiles add column if not exists w_960 int not null default 0;
alter table public.profiles add column if not exists d_960 int not null default 0;
alter table public.profiles add column if not exists l_960 int not null default 0;

create or replace function public._set_variant(p_game uuid, p_variant text, p_fen text) returns void
language sql security definer set search_path = public as $$
  update games g set variant = p_variant, start_fen = p_fen, rated = true,
         white_rating = (select r_960 from profiles where id = g.white),
         black_rating = (select r_960 from profiles where id = g.black)
   where g.id = p_game
$$;
revoke all on function public._set_variant(uuid, text, text) from public, anon, authenticated;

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
    return c.game_id;
  end if;
  if c.status <> 'open' then raise exception 'El desafío ya no está disponible'; end if;
  if c.from_id = me then raise exception 'Es tu propio desafío: compártelo con un amigo'; end if;
  if c.to_id is not null and c.to_id <> me then raise exception 'Este desafío es para otra persona'; end if;
  if _blocked(me, c.from_id) then raise exception 'El desafío ya no está disponible'; end if;
  col := case when c.color = 'r' then (case when random() < 0.5 then 'w' else 'b' end) else c.color end;
  if col = 'w' then w := c.from_id; b := me; else w := me; b := c.from_id; end if;
  gid := _new_game(w, b, c.tc, case when c.tc like 'corr-%' then 'corr' else 'online' end);
  if c.variant is not null then perform _set_variant(gid, c.variant, c.start_fen); end if;
  update challenges set status = 'accepted', game_id = gid, to_id = coalesce(to_id, me) where id = c.id;
  return gid;
end $$;

create or replace function public.offer_rematch(p_game uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); g public.games; gid uuid;
begin
  select * into g from games where id = p_game for update;
  if not found or me not in (g.white, g.black) or g.status <> 'finished' then raise exception 'No disponible'; end if;
  if g.rematch_game is not null then return g.rematch_game; end if;
  if g.rematch_offer is not null and g.rematch_offer <> me then
    gid := _new_game(g.black, g.white, g.tc, g.mode);
    if g.variant is not null then perform _set_variant(gid, g.variant, g.start_fen); end if;
    update games set rematch_game = gid, updated_at = now() where id = p_game;
    return gid;
  end if;
  update games set rematch_offer = me, updated_at = now() where id = p_game;
  return null;
end $$;

-- Chess960 usa su propio rating (r_960), uno solo para todos los ritmos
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
    if g.variant = '960' then
      dw := _elo_delta(pw.r_960, pb.r_960, sw, pw.g_960);
      db := _elo_delta(pb.r_960, pw.r_960, 1 - sw, pb.g_960);
      update profiles set r_960 = greatest(100, r_960 + dw), g_960 = g_960 + 1,
             w_960 = w_960 + (sw = 1)::int, d_960 = d_960 + (sw = 0.5)::int, l_960 = l_960 + (sw = 0)::int where id = g.white;
      update profiles set r_960 = greatest(100, r_960 + db), g_960 = g_960 + 1,
             w_960 = w_960 + (sw = 0)::int, d_960 = d_960 + (sw = 0.5)::int, l_960 = l_960 + (sw = 1)::int where id = g.black;
    else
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
  end if;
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
-- ================================================================ 960: ranking de amigos y búsqueda de rival
alter table public.seeks add column if not exists variant text check (variant in ('960'));

-- ranking de amigos con el rating de Chess960 (versión 2: no cambia la firma de friends_ranking)
create or replace function public.friends_ranking_v2()
returns table(id uuid, username text, r_bala int, r_blitz int, r_rapidas int, r_corr int, r_960 int,
              g_bala int, g_blitz int, g_rapidas int, g_corr int, g_960 int, is_me boolean)
language sql stable security definer set search_path = public as $$
  select p.id, p.username, p.r_bala, p.r_blitz, p.r_rapidas, p.r_corr, p.r_960,
         p.g_bala, p.g_blitz, p.g_rapidas, p.g_corr, p.g_960, p.id = auth.uid()
    from profiles p
   where p.id = auth.uid()
      or p.id in (select case when f.a = auth.uid() then f.b else f.a end
                    from friendships f where auth.uid() in (f.a, f.b) and f.status = 'accepted')
   order by p.r_blitz desc
$$;
revoke all on function public.friends_ranking_v2() from public, anon;
grant execute on function public.friends_ranking_v2() to authenticated;

-- búsqueda de rival (normal y 960 por separado; 960 empareja por r_960)
create or replace function public._find_match(p_tc text, p_variant text) returns uuid
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); mine public.seeks; opp public.seeks; r int; waited int; gid uuid; w uuid; b uuid;
begin
  if p_tc not in ('1+0', '1+1', '2+1', '3+0', '3+2', '5+0', '5+3', '10+0', '10+5', '15+10', '30+0') then raise exception 'Ritmo no disponible para búsqueda'; end if;
  if p_variant is not null and p_variant <> '960' then raise exception 'Variante no disponible'; end if;
  select * into mine from seeks where user_id = me for update;
  if found and mine.game_id is not null then
    delete from seeks where user_id = me;
    return mine.game_id;
  end if;
  r := case when p_variant = '960' then (select r_960 from profiles where id = me) else _rating(me, _tc_cat(p_tc)) end;
  waited := coalesce(extract(epoch from now() - mine.created_at)::int, 0);
  select * into opp from seeks s
   where s.user_id <> me and s.tc = p_tc and s.variant is not distinct from p_variant
     and s.game_id is null and s.last_seen > now() - interval '15 seconds'
     and not _blocked(me, s.user_id)
     and abs(s.rating - r) <= 150 + 10 * greatest(waited, extract(epoch from now() - s.created_at)::int)
   order by s.created_at
   limit 1 for update skip locked;
  if found then
    if random() < 0.5 then w := me; b := opp.user_id; else w := opp.user_id; b := me; end if;
    gid := _new_game(w, b, p_tc, 'online');
    if p_variant is not null then perform _set_variant(gid, p_variant, _fen960()); end if;
    update seeks set game_id = gid where user_id = opp.user_id;
    delete from seeks where user_id = me;
    return gid;
  end if;
  insert into seeks (user_id, tc, rating, variant) values (me, p_tc, r, p_variant)
  on conflict (user_id) do update set rating = excluded.rating, last_seen = now(),
    created_at = case when seeks.tc <> excluded.tc or seeks.variant is distinct from excluded.variant then now() else seeks.created_at end,
    tc = excluded.tc, variant = excluded.variant;
  return null;
end $$;
revoke all on function public._find_match(text, text) from public, anon, authenticated;

create or replace function public.find_match(p_tc text) returns uuid
language sql security definer set search_path = public as $$ select _find_match(p_tc, null) $$;
create or replace function public.find_match960(p_tc text) returns uuid
language sql security definer set search_path = public as $$ select _find_match(p_tc, '960') $$;
revoke all on function public.find_match960(text) from public, anon;
grant execute on function public.find_match960(text) to authenticated;

create or replace function public.seek_counts() returns table(tc text, n integer)
language sql stable security definer set search_path = public as $$
  select tc, count(*)::int from seeks where game_id is null and variant is null and user_id <> auth.uid() and last_seen > now() - interval '15 seconds' group by tc
$$;
create or replace function public.seek_counts960() returns table(tc text, n integer)
language sql stable security definer set search_path = public as $$
  select tc, count(*)::int from seeks where game_id is null and variant = '960' and user_id <> auth.uid() and last_seen > now() - interval '15 seconds' group by tc
$$;
revoke all on function public.seek_counts960() from public, anon;
grant execute on function public.seek_counts960() to authenticated;

-- ================================================================ nombre de usuario sin usar el correo
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare base text; cand text; n int := 0;
begin
  base := regexp_replace(coalesce(split_part(new.raw_user_meta_data->>'full_name', ' ', 1), 'jugador'), '[^a-zA-Z0-9_]', '', 'g');
  if length(base) < 3 or public._reserved_name(base) then base := 'jugador'; end if;
  base := left(base, 14);
  cand := case when base = 'jugador' then base || (100 + floor(random() * 900))::int else base end;
  while exists (select 1 from public.profiles where lower(username) = lower(cand)) loop
    n := n + 1;
    cand := base || (100 + floor(random() * 9000))::int;
    exit when n > 30;
  end loop;
  insert into public.profiles (id, username, display_name, avatar_url)
  values (new.id, cand, coalesce(new.raw_user_meta_data->>'full_name', cand), new.raw_user_meta_data->>'avatar_url')
  on conflict (id) do nothing;
  return new;
end $$;
-- Seguridad: el ELO del bot lo fija el servidor según el nivel, no el teléfono.
-- Evita inflar el rating vs-computador declarando "le gané a un bot de 3500".
create or replace function public.record_bot_game(p_sans text[], p_result text, p_reason text, p_color text, p_level integer, p_level_elo integer, p_tc text, p_opening_eco text, p_opening_name text, p_pgn text, p_client_id text DEFAULT NULL::text)
 returns games
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare me uuid := _require_me(); p public.profiles; g public.games; score numeric; d int := 0; v_rated boolean;
        cat text; r int; n int; recent int; lvl_elo int;
begin
  if p_result not in ('1-0', '0-1', '1/2-1/2') or p_color not in ('w', 'b') then raise exception 'Datos inválidos'; end if;
  -- el ELO del rival se deriva del nivel en el servidor (no se confía en el cliente)
  lvl_elo := case p_level when 1 then 450 when 2 then 700 when 3 then 950 when 4 then 1150 when 5 then 1350
                          when 6 then 1600 when 7 then 1900 when 8 then 2200 when 9 then 2600 when 10 then 3000 end;
  if lvl_elo is null then raise exception 'Nivel inválido'; end if;
  perform _check_bot_payload(p_sans, p_reason, p_tc, p_opening_eco, p_opening_name, p_pgn, p_client_id, p_level);
  if p_client_id is not null then
    select * into g from games where owner = me and client_id = p_client_id;
    if found then return g; end if;
  end if;
  select count(*) into recent from games where owner = me and mode = 'bot' and created_at > now() - interval '1 day';
  if recent >= 150 then raise exception 'Límite diario de partidas contra el bot alcanzado' using errcode = 'P0001'; end if;
  cat := _tc_cat(p_tc);
  select * into p from profiles where id = me for update;
  r := case cat when 'bala' then p.b_bala when 'blitz' then p.b_blitz when 'rapidas' then p.b_rapidas else p.b_corr end;
  n := case cat when 'bala' then p.bg_bala when 'blitz' then p.bg_blitz when 'rapidas' then p.bg_rapidas else p.bg_corr end;
  score := case when p_result = '1/2-1/2' then 0.5 when (p_result = '1-0') = (p_color = 'w') then 1 else 0 end;
  v_rated := (coalesce(array_length(p_sans, 1), 0) >= 10 or p_reason = 'Jaque mate')
             and (select count(*) from games where owner = me and mode = 'bot' and rated and created_at > now() - interval '1 day') < 40;
  if v_rated then
    d := _elo_delta(r, lvl_elo, score, n);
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
          case when p_color = 'w' then r else lvl_elo end,
          case when p_color = 'b' then r else lvl_elo end,
          case when p_color = 'w' and v_rated then d end, case when p_color = 'b' and v_rated then d end,
          p_opening_eco, p_opening_name, p_pgn, now(), p_client_id)
  returning * into g;
  return g;
end $function$;

-- Seguridad: revocar el helper interno que quedó ejecutable por usuarios.
revoke execute on function public._friend_of_me(uuid) from authenticated, anon, public;
-- Ranking público global de ajedrez clásico (online PvP), por ritmo.
-- Solo lista a quienes ya jugaron al menos 1 partida valorada en ese ritmo.
create or replace function public.public_ranking(p_cat text, p_limit integer default 200)
 returns table(rank integer, username text, avatar_url text, rating integer, games integer, is_me boolean)
 language sql stable security definer set search_path to 'public'
as $function$
  select (row_number() over (order by rt desc, gm desc, lower(username)))::int as rank,
         username, avatar_url, rt as rating, gm as games, id = auth.uid() as is_me
  from (
    select p.id, p.username, p.avatar_url,
      case p_cat when 'bala' then p.r_bala when 'blitz' then p.r_blitz when 'rapidas' then p.r_rapidas when 'corr' then p.r_corr end as rt,
      case p_cat when 'bala' then p.g_bala when 'blitz' then p.g_blitz when 'rapidas' then p.g_rapidas when 'corr' then p.g_corr end as gm
    from profiles p
  ) s
  where p_cat in ('bala','blitz','rapidas','corr') and rt is not null and gm >= 1
  order by rank
  limit least(greatest(coalesce(p_limit,200),1), 500)
$function$;
grant execute on function public.public_ranking(text,integer) to authenticated, anon;

-- ===================== Comunidad · Fase 1: Noticias (dic-2026) =====================
-- Alimentadas por RSS/Atom vía la edge function «news_fetch» (service role).
-- Solo se guardan titular + resumen corto + enlace + fecha (sin reproducir el artículo).
create table if not exists public.news_items (
  id uuid primary key default gen_random_uuid(),
  source text not null,
  title text not null,
  summary text,
  url text not null unique,
  published_at timestamptz,
  fetched_at timestamptz not null default now()
);
create index if not exists news_items_order_idx
  on public.news_items (coalesce(published_at, fetched_at) desc);
create table if not exists public.news_sources (
  id uuid primary key default gen_random_uuid(),
  name text not null, url text not null unique,
  enabled boolean not null default true, added_at timestamptz not null default now()
);
alter table public.news_items enable row level security;
alter table public.news_sources enable row level security;
revoke select, insert, update, delete on public.news_items  from anon, authenticated;
revoke select, insert, update, delete on public.news_sources from anon, authenticated;
-- feeds iniciales (editables): Lichess (atom) y Chess.com (rss)

-- ===================== Comunidad · Fase 2: Muro + admin (dic-2026) =====================
alter table public.profiles add column if not exists is_admin boolean not null default false;
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false);
$$;
create table if not exists public.posts (
  id uuid primary key default gen_random_uuid(),
  author uuid not null references public.profiles(id) on delete cascade,
  body text not null, created_at timestamptz not null default now(),
  reply_count int not null default 0, hidden boolean not null default false
);
create index if not exists posts_created_idx on public.posts (created_at desc) where not hidden;
create table if not exists public.post_comments (
  id uuid primary key default gen_random_uuid(),
  post uuid not null references public.posts(id) on delete cascade,
  author uuid not null references public.profiles(id) on delete cascade,
  body text not null, created_at timestamptz not null default now(), hidden boolean not null default false
);
create index if not exists post_comments_post_idx on public.post_comments (post, created_at);
create table if not exists public.content_reports (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('post','comment')), target uuid not null,
  reporter uuid not null references public.profiles(id) on delete cascade,
  reason text, created_at timestamptz not null default now(),
  unique (kind, target, reporter)
);
alter table public.posts enable row level security;
alter table public.post_comments enable row level security;
alter table public.content_reports enable row level security;
revoke insert, update, delete on public.posts, public.post_comments, public.content_reports from anon, authenticated;
revoke select on public.posts, public.post_comments, public.content_reports from anon, authenticated;
create or replace function public.create_post(p_body text)
returns uuid language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); b text := btrim(p_body); nid uuid; recent int;
begin
  if me is null then raise exception 'No autenticado' using errcode = '28000'; end if;
  if length(b) < 2 then raise exception 'Escribe algo un poco mas largo' using errcode='P0001'; end if;
  if length(b) > 500 then raise exception 'Maximo 500 caracteres' using errcode='P0001'; end if;
  select count(*) into recent from public.posts where author = me and created_at > now() - interval '1 hour';
  if recent >= 15 then raise exception 'Demasiadas publicaciones en la ultima hora. Espera un poco.' using errcode='P0001'; end if;
  if exists (select 1 from public.posts where author = me and created_at > now() - interval '15 seconds') then
    raise exception 'Vas muy rapido: espera unos segundos.' using errcode='P0001'; end if;
  insert into public.posts(author, body) values (me, b) returning id into nid; return nid;
end $$;
create or replace function public.create_comment(p_post uuid, p_body text)
returns uuid language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); b text := btrim(p_body); nid uuid; recent int;
begin
  if me is null then raise exception 'No autenticado' using errcode='28000'; end if;
  if not exists (select 1 from public.posts where id = p_post and not hidden) then raise exception 'Esa publicacion no existe' using errcode='P0001'; end if;
  if length(b) < 1 then raise exception 'Escribe un comentario' using errcode='P0001'; end if;
  if length(b) > 300 then raise exception 'Maximo 300 caracteres' using errcode='P0001'; end if;
  select count(*) into recent from public.post_comments where author = me and created_at > now() - interval '1 hour';
  if recent >= 40 then raise exception 'Demasiados comentarios en la ultima hora. Espera un poco.' using errcode='P0001'; end if;
  insert into public.post_comments(post, author, body) values (p_post, me, b) returning id into nid;
  update public.posts set reply_count = reply_count + 1 where id = p_post; return nid;
end $$;
create or replace function public.list_posts(p_limit int default 40, p_before timestamptz default null)
returns table(id uuid, username text, body text, created_at timestamptz, reply_count int, mine boolean, can_del boolean)
language sql stable security definer set search_path = public as $$
  select p.id, pr.username, p.body, p.created_at, p.reply_count,
         (p.author = auth.uid()) as mine, (p.author = auth.uid() or public.is_admin()) as can_del
  from public.posts p join public.profiles pr on pr.id = p.author
  where not p.hidden and (p_before is null or p.created_at < p_before)
  order by p.created_at desc limit least(coalesce(p_limit,40), 50);
$$;
create or replace function public.list_comments(p_post uuid)
returns table(id uuid, username text, body text, created_at timestamptz, mine boolean, can_del boolean)
language sql stable security definer set search_path = public as $$
  select c.id, pr.username, c.body, c.created_at,
         (c.author = auth.uid()) as mine, (c.author = auth.uid() or public.is_admin()) as can_del
  from public.post_comments c join public.profiles pr on pr.id = c.author
  where c.post = p_post and not c.hidden order by c.created_at asc;
$$;
create or replace function public.delete_post(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'No autenticado' using errcode='28000'; end if;
  if not exists (select 1 from public.posts where id = p_id and (author = me or public.is_admin())) then
    raise exception 'No puedes borrar esto' using errcode='P0001'; end if;
  update public.posts set hidden = true where id = p_id;
  update public.post_comments set hidden = true where post = p_id;
end $$;
create or replace function public.delete_comment(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); pst uuid;
begin
  if me is null then raise exception 'No autenticado' using errcode='28000'; end if;
  select post into pst from public.post_comments where id = p_id and not hidden and (author = me or public.is_admin());
  if pst is null then raise exception 'No puedes borrar esto' using errcode='P0001'; end if;
  update public.post_comments set hidden = true where id = p_id;
  update public.posts set reply_count = greatest(reply_count - 1, 0) where id = pst;
end $$;
create or replace function public.report_content(p_kind text, p_id uuid, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); recent int;
begin
  if me is null then raise exception 'No autenticado' using errcode='28000'; end if;
  if p_kind not in ('post','comment') then raise exception 'Tipo invalido'; end if;
  select count(*) into recent from public.content_reports where reporter = me and created_at > now() - interval '1 hour';
  if recent >= 30 then raise exception 'Demasiados reportes. Espera un poco.' using errcode='P0001'; end if;
  insert into public.content_reports(kind, target, reporter, reason)
  values (p_kind, p_id, me, left(coalesce(p_reason,''), 300))
  on conflict (kind, target, reporter) do nothing;
end $$;
create or replace function public.list_reports(p_limit int default 50)
returns table(kind text, target uuid, reports bigint, body text, username text, last_at timestamptz)
language sql stable security definer set search_path = public as $$
  select r.kind, r.target, count(*) as reports,
    case when r.kind='post' then (select body from public.posts where id=r.target) else (select body from public.post_comments where id=r.target) end as body,
    case when r.kind='post' then (select pr.username from public.posts p join public.profiles pr on pr.id=p.author where p.id=r.target)
         else (select pr.username from public.post_comments c join public.profiles pr on pr.id=c.author where c.id=r.target) end as username,
    max(r.created_at) as last_at
  from public.content_reports r where public.is_admin()
  group by r.kind, r.target order by max(r.created_at) desc limit least(coalesce(p_limit,50),100);
$$;
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in ('create_post','create_comment','list_posts','list_comments','delete_post','delete_comment','report_content','list_reports')
  loop execute format('revoke all on function %s from public, anon', f.sig); execute format('grant execute on function %s to authenticated', f.sig); end loop;
end $$;

-- ===================== Comunidad · Fase 3: Foros (dic-2026) =====================
-- ============ Comunidad Fase 3: Foros por temas ============
create table if not exists public.forum_categories (
  id text primary key, name text not null, description text, sort int not null default 0, enabled boolean not null default true
);
insert into public.forum_categories (id, name, description, sort) values
  ('general','General','Charla libre sobre ajedrez',1),
  ('aperturas','Aperturas','Lineas, repertorios y teoria',2),
  ('tactica','Tactica y estrategia','Combinaciones, planes y finales',3),
  ('torneos','Torneos y partidas','Comenta torneos y tus partidas',4),
  ('ayuda','Ayuda y sugerencias','Dudas de la app e ideas',5)
on conflict (id) do nothing;

create table if not exists public.forum_threads (
  id uuid primary key default gen_random_uuid(),
  category text not null references public.forum_categories(id),
  author uuid not null references public.profiles(id) on delete cascade,
  title text not null, body text not null,
  created_at timestamptz not null default now(), last_at timestamptz not null default now(),
  reply_count int not null default 0, hidden boolean not null default false
);
create index if not exists forum_threads_cat_idx on public.forum_threads (category, last_at desc) where not hidden;

create table if not exists public.forum_replies (
  id uuid primary key default gen_random_uuid(),
  thread uuid not null references public.forum_threads(id) on delete cascade,
  author uuid not null references public.profiles(id) on delete cascade,
  body text not null, created_at timestamptz not null default now(), hidden boolean not null default false
);
create index if not exists forum_replies_thread_idx on public.forum_replies (thread, created_at);

alter table public.forum_categories enable row level security;
alter table public.forum_threads enable row level security;
alter table public.forum_replies enable row level security;
revoke insert, update, delete on public.forum_categories, public.forum_threads, public.forum_replies from anon, authenticated;
revoke select on public.forum_categories, public.forum_threads, public.forum_replies from anon, authenticated;

alter table public.content_reports drop constraint if exists content_reports_kind_check;
alter table public.content_reports add constraint content_reports_kind_check check (kind in ('post','comment','thread','reply'));

create or replace function public.list_categories()
returns table(id text, name text, description text, threads bigint, last_at timestamptz)
language sql stable security definer set search_path = public as $$
  select c.id, c.name, c.description,
    (select count(*) from public.forum_threads t where t.category = c.id and not t.hidden) as threads,
    (select max(t.last_at) from public.forum_threads t where t.category = c.id and not t.hidden) as last_at
  from public.forum_categories c where c.enabled order by c.sort;
$$;

create or replace function public.create_thread(p_category text, p_title text, p_body text)
returns uuid language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); t text := btrim(p_title); b text := btrim(p_body); nid uuid; recent int;
begin
  if me is null then raise exception 'No autenticado' using errcode='28000'; end if;
  if not exists (select 1 from public.forum_categories where id = p_category and enabled) then raise exception 'Categoria invalida' using errcode='P0001'; end if;
  if length(t) < 3 then raise exception 'El titulo es muy corto' using errcode='P0001'; end if;
  if length(t) > 120 then raise exception 'Maximo 120 caracteres en el titulo' using errcode='P0001'; end if;
  if length(b) < 2 then raise exception 'Escribe un poco mas' using errcode='P0001'; end if;
  if length(b) > 2000 then raise exception 'Maximo 2000 caracteres' using errcode='P0001'; end if;
  select count(*) into recent from public.forum_threads where author = me and created_at > now() - interval '1 hour';
  if recent >= 10 then raise exception 'Demasiados temas en la ultima hora. Espera un poco.' using errcode='P0001'; end if;
  insert into public.forum_threads(category, author, title, body) values (p_category, me, t, b) returning id into nid;
  return nid;
end $$;

create or replace function public.list_threads(p_category text, p_limit int default 40, p_before timestamptz default null)
returns table(id uuid, title text, username text, created_at timestamptz, last_at timestamptz, reply_count int, mine boolean, can_del boolean)
language sql stable security definer set search_path = public as $$
  select t.id, t.title, pr.username, t.created_at, t.last_at, t.reply_count,
         (t.author = auth.uid()) as mine, (t.author = auth.uid() or public.is_admin()) as can_del
  from public.forum_threads t join public.profiles pr on pr.id = t.author
  where t.category = p_category and not t.hidden and (p_before is null or t.last_at < p_before)
  order by t.last_at desc limit least(coalesce(p_limit,40), 50);
$$;

create or replace function public.get_thread(p_id uuid)
returns table(id uuid, category text, title text, body text, username text, created_at timestamptz, reply_count int, mine boolean, can_del boolean)
language sql stable security definer set search_path = public as $$
  select t.id, t.category, t.title, t.body, pr.username, t.created_at, t.reply_count,
         (t.author = auth.uid()) as mine, (t.author = auth.uid() or public.is_admin()) as can_del
  from public.forum_threads t join public.profiles pr on pr.id = t.author
  where t.id = p_id and not t.hidden;
$$;

create or replace function public.list_replies(p_thread uuid)
returns table(id uuid, username text, body text, created_at timestamptz, mine boolean, can_del boolean)
language sql stable security definer set search_path = public as $$
  select r.id, pr.username, r.body, r.created_at,
         (r.author = auth.uid()) as mine, (r.author = auth.uid() or public.is_admin()) as can_del
  from public.forum_replies r join public.profiles pr on pr.id = r.author
  where r.thread = p_thread and not r.hidden order by r.created_at asc;
$$;

create or replace function public.create_reply(p_thread uuid, p_body text)
returns uuid language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); b text := btrim(p_body); nid uuid; recent int;
begin
  if me is null then raise exception 'No autenticado' using errcode='28000'; end if;
  if not exists (select 1 from public.forum_threads where id = p_thread and not hidden) then raise exception 'Ese tema no existe' using errcode='P0001'; end if;
  if length(b) < 1 then raise exception 'Escribe una respuesta' using errcode='P0001'; end if;
  if length(b) > 2000 then raise exception 'Maximo 2000 caracteres' using errcode='P0001'; end if;
  select count(*) into recent from public.forum_replies where author = me and created_at > now() - interval '1 hour';
  if recent >= 40 then raise exception 'Demasiadas respuestas en la ultima hora. Espera un poco.' using errcode='P0001'; end if;
  insert into public.forum_replies(thread, author, body) values (p_thread, me, b) returning id into nid;
  update public.forum_threads set reply_count = reply_count + 1, last_at = now() where id = p_thread;
  return nid;
end $$;

create or replace function public.delete_thread(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'No autenticado' using errcode='28000'; end if;
  if not exists (select 1 from public.forum_threads where id = p_id and (author = me or public.is_admin())) then raise exception 'No puedes borrar esto' using errcode='P0001'; end if;
  update public.forum_threads set hidden = true where id = p_id;
  update public.forum_replies set hidden = true where thread = p_id;
end $$;

create or replace function public.delete_reply(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); th uuid;
begin
  if me is null then raise exception 'No autenticado' using errcode='28000'; end if;
  select thread into th from public.forum_replies where id = p_id and not hidden and (author = me or public.is_admin());
  if th is null then raise exception 'No puedes borrar esto' using errcode='P0001'; end if;
  update public.forum_replies set hidden = true where id = p_id;
  update public.forum_threads set reply_count = greatest(reply_count - 1, 0) where id = th;
end $$;

create or replace function public.report_content(p_kind text, p_id uuid, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); recent int;
begin
  if me is null then raise exception 'No autenticado' using errcode='28000'; end if;
  if p_kind not in ('post','comment','thread','reply') then raise exception 'Tipo invalido'; end if;
  select count(*) into recent from public.content_reports where reporter = me and created_at > now() - interval '1 hour';
  if recent >= 30 then raise exception 'Demasiados reportes. Espera un poco.' using errcode='P0001'; end if;
  insert into public.content_reports(kind, target, reporter, reason)
  values (p_kind, p_id, me, left(coalesce(p_reason,''), 300)) on conflict (kind, target, reporter) do nothing;
end $$;

create or replace function public.list_reports(p_limit int default 50)
returns table(kind text, target uuid, reports bigint, body text, username text, last_at timestamptz)
language sql stable security definer set search_path = public as $$
  select r.kind, r.target, count(*) as reports,
    case r.kind
      when 'post' then (select body from public.posts where id=r.target)
      when 'comment' then (select body from public.post_comments where id=r.target)
      when 'thread' then (select title || ' — ' || left(body,120) from public.forum_threads where id=r.target)
      else (select body from public.forum_replies where id=r.target) end as body,
    case r.kind
      when 'post' then (select pr.username from public.posts p join public.profiles pr on pr.id=p.author where p.id=r.target)
      when 'comment' then (select pr.username from public.post_comments c join public.profiles pr on pr.id=c.author where c.id=r.target)
      when 'thread' then (select pr.username from public.forum_threads t join public.profiles pr on pr.id=t.author where t.id=r.target)
      else (select pr.username from public.forum_replies x join public.profiles pr on pr.id=x.author where x.id=r.target) end as username,
    max(r.created_at) as last_at
  from public.content_reports r where public.is_admin()
  group by r.kind, r.target order by max(r.created_at) desc limit least(coalesce(p_limit,50),100);
$$;

do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in ('list_categories','create_thread','list_threads','get_thread','list_replies','create_reply','delete_thread','delete_reply','report_content','list_reports')
  loop execute format('revoke all on function %s from public, anon', f.sig); execute format('grant execute on function %s to authenticated', f.sig); end loop;
end $$;
revoke all on function public.is_admin() from public, anon, authenticated;

-- ===================== Noticias: acceso por RPC (llaves nuevas) =====================
-- La edge function usa la llave pública + estas funciones security-definer en vez de la
-- service_role legada. news_upsert va protegida por app_secrets('news_secret').
-- (definiciones de news_feeds, news_last_fetch, get_news, news_upsert — ver migración news_rpc_access)

-- ===================== Comunidad: me gusta en publicaciones (dic-2026) =====================
create table if not exists public.post_likes (
  post uuid not null references public.posts(id) on delete cascade,
  liker uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(), primary key (post, liker)
);
create index if not exists post_likes_post_idx on public.post_likes (post);
alter table public.post_likes enable row level security;
revoke select, insert, update, delete on public.post_likes from anon, authenticated;
create or replace function public.toggle_like(p_post uuid)
returns table(likes int, liked boolean)
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); now_liked boolean;
begin
  if me is null then raise exception 'No autenticado' using errcode='28000'; end if;
  if not exists (select 1 from public.posts where id = p_post and not hidden) then raise exception 'Esa publicacion no existe' using errcode='P0001'; end if;
  if exists (select 1 from public.post_likes where post = p_post and liker = me) then
    delete from public.post_likes where post = p_post and liker = me; now_liked := false;
  else
    insert into public.post_likes(post, liker) values (p_post, me) on conflict do nothing; now_liked := true;
  end if;
  return query select (select count(*)::int from public.post_likes where post = p_post), now_liked;
end $$;
drop function if exists public.list_posts(int, timestamptz);
create or replace function public.list_posts(p_limit int default 40, p_before timestamptz default null)
returns table(id uuid, username text, body text, created_at timestamptz, reply_count int, likes int, liked boolean, mine boolean, can_del boolean)
language sql stable security definer set search_path = public as $$
  select p.id, pr.username, p.body, p.created_at, p.reply_count,
         (select count(*)::int from public.post_likes pl where pl.post = p.id) as likes,
         exists(select 1 from public.post_likes pl where pl.post = p.id and pl.liker = auth.uid()) as liked,
         (p.author = auth.uid()) as mine, (p.author = auth.uid() or public.is_admin()) as can_del
  from public.posts p join public.profiles pr on pr.id = p.author
  where not p.hidden and (p_before is null or p.created_at < p_before)
  order by p.created_at desc limit least(coalesce(p_limit,40), 50);
$$;
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in ('toggle_like','list_posts')
  loop execute format('revoke all on function %s from public, anon', f.sig); execute format('grant execute on function %s to authenticated', f.sig); end loop;
end $$;

-- ===================== Comunidad: me gusta generalizado (post/comentario/tema/respuesta) =====================
create table if not exists public.content_likes (
  kind text not null check (kind in ('post','comment','thread','reply')),
  target uuid not null,
  liker uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(), primary key (kind, target, liker)
);
create index if not exists content_likes_tgt_idx on public.content_likes (kind, target);
alter table public.content_likes enable row level security;
revoke select, insert, update, delete on public.content_likes from anon, authenticated;
insert into public.content_likes (kind, target, liker, created_at)
select 'post', post, liker, created_at from public.post_likes on conflict do nothing;
create or replace function public._likeable_exists(p_kind text, p_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select case p_kind
    when 'post' then exists(select 1 from public.posts where id=p_id and not hidden)
    when 'comment' then exists(select 1 from public.post_comments where id=p_id and not hidden)
    when 'thread' then exists(select 1 from public.forum_threads where id=p_id and not hidden)
    when 'reply' then exists(select 1 from public.forum_replies where id=p_id and not hidden)
    else false end;
$$;
drop function if exists public.toggle_like(uuid);
create or replace function public.toggle_like(p_kind text, p_id uuid)
returns table(likes int, liked boolean)
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); now_liked boolean;
begin
  if me is null then raise exception 'No autenticado' using errcode='28000'; end if;
  if p_kind not in ('post','comment','thread','reply') then raise exception 'Tipo invalido'; end if;
  if not public._likeable_exists(p_kind, p_id) then raise exception 'No existe' using errcode='P0001'; end if;
  if exists (select 1 from public.content_likes where kind=p_kind and target=p_id and liker=me) then
    delete from public.content_likes where kind=p_kind and target=p_id and liker=me; now_liked := false;
  else
    insert into public.content_likes(kind,target,liker) values (p_kind,p_id,me) on conflict do nothing; now_liked := true;
  end if;
  return query select (select count(*)::int from public.content_likes where kind=p_kind and target=p_id), now_liked;
end $$;
create or replace function public._likes(p_kind text, p_id uuid) returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from public.content_likes where kind=p_kind and target=p_id; $$;
create or replace function public._liked(p_kind text, p_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from public.content_likes where kind=p_kind and target=p_id and liker=auth.uid()); $$;
drop function if exists public.list_posts(int, timestamptz);
create or replace function public.list_posts(p_limit int default 40, p_before timestamptz default null)
returns table(id uuid, username text, body text, created_at timestamptz, reply_count int, likes int, liked boolean, mine boolean, can_del boolean)
language sql stable security definer set search_path = public as $$
  select p.id, pr.username, p.body, p.created_at, p.reply_count,
         public._likes('post',p.id), public._liked('post',p.id),
         (p.author = auth.uid()), (p.author = auth.uid() or public.is_admin())
  from public.posts p join public.profiles pr on pr.id = p.author
  where not p.hidden and (p_before is null or p.created_at < p_before)
  order by p.created_at desc limit least(coalesce(p_limit,40), 50); $$;
drop function if exists public.list_comments(uuid);
create or replace function public.list_comments(p_post uuid)
returns table(id uuid, username text, body text, created_at timestamptz, likes int, liked boolean, mine boolean, can_del boolean)
language sql stable security definer set search_path = public as $$
  select c.id, pr.username, c.body, c.created_at, public._likes('comment',c.id), public._liked('comment',c.id),
         (c.author = auth.uid()), (c.author = auth.uid() or public.is_admin())
  from public.post_comments c join public.profiles pr on pr.id = c.author
  where c.post = p_post and not c.hidden order by c.created_at asc; $$;
drop function if exists public.get_thread(uuid);
create or replace function public.get_thread(p_id uuid)
returns table(id uuid, category text, title text, body text, username text, created_at timestamptz, reply_count int, likes int, liked boolean, mine boolean, can_del boolean)
language sql stable security definer set search_path = public as $$
  select t.id, t.category, t.title, t.body, pr.username, t.created_at, t.reply_count,
         public._likes('thread',t.id), public._liked('thread',t.id),
         (t.author = auth.uid()), (t.author = auth.uid() or public.is_admin())
  from public.forum_threads t join public.profiles pr on pr.id = t.author where t.id = p_id and not t.hidden; $$;
drop function if exists public.list_replies(uuid);
create or replace function public.list_replies(p_thread uuid)
returns table(id uuid, username text, body text, created_at timestamptz, likes int, liked boolean, mine boolean, can_del boolean)
language sql stable security definer set search_path = public as $$
  select r.id, pr.username, r.body, r.created_at, public._likes('reply',r.id), public._liked('reply',r.id),
         (r.author = auth.uid()), (r.author = auth.uid() or public.is_admin())
  from public.forum_replies r join public.profiles pr on pr.id = r.author
  where r.thread = p_thread and not r.hidden order by r.created_at asc; $$;
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in ('toggle_like','list_posts','list_comments','get_thread','list_replies')
  loop execute format('revoke all on function %s from public, anon', f.sig); execute format('grant execute on function %s to authenticated', f.sig); end loop;
end $$;

-- ===================== Comunidad: centro de notificaciones en la app (dic-2026) =====================
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('comment','reply','like')),
  ref_kind text not null, ref_id uuid not null,
  actor uuid references public.profiles(id) on delete set null,
  read boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists notifications_owner_idx on public.notifications (owner, updated_at desc);
create unique index if not exists notifications_like_uniq on public.notifications (owner, ref_kind, ref_id) where kind = 'like';
alter table public.notifications enable row level security;
revoke select, insert, update, delete on public.notifications from anon, authenticated;
create or replace function public._notify(p_owner uuid, p_kind text, p_ref_kind text, p_ref_id uuid, p_actor uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_owner is null or p_owner = p_actor then return; end if;
  if p_kind = 'like' then
    insert into public.notifications(owner, kind, ref_kind, ref_id, actor)
    values (p_owner, 'like', p_ref_kind, p_ref_id, p_actor)
    on conflict (owner, ref_kind, ref_id) where kind = 'like'
    do update set read = false, actor = p_actor, updated_at = now();
  else
    insert into public.notifications(owner, kind, ref_kind, ref_id, actor)
    values (p_owner, p_kind, p_ref_kind, p_ref_id, p_actor);
  end if;
end $$;
revoke all on function public._notify(uuid,text,text,uuid,uuid) from public, anon, authenticated;
create or replace function public.list_notifications(p_limit int default 30)
returns table(id uuid, kind text, actor_name text, likers int, nav_kind text, nav_id uuid, title text, read boolean, at timestamptz)
language sql stable security definer set search_path = public as $$
  select n.id, n.kind,
    (select username from public.profiles where id = n.actor) as actor_name,
    case when n.kind='like' then (select count(*)::int from public.content_likes cl where cl.kind=n.ref_kind and cl.target=n.ref_id) end as likers,
    case n.ref_kind when 'thread' then 'thread' when 'reply' then 'thread' else 'post' end as nav_kind,
    case n.ref_kind
      when 'post' then n.ref_id when 'comment' then (select post from public.post_comments where id=n.ref_id)
      when 'thread' then n.ref_id when 'reply' then (select thread from public.forum_replies where id=n.ref_id) end as nav_id,
    case n.ref_kind
      when 'thread' then (select title from public.forum_threads where id=n.ref_id)
      when 'reply' then (select t.title from public.forum_threads t join public.forum_replies r on r.thread=t.id where r.id=n.ref_id) end as title,
    n.read, greatest(n.created_at, n.updated_at) as at
  from public.notifications n where n.owner = auth.uid()
  order by greatest(n.created_at, n.updated_at) desc limit least(coalesce(p_limit,30),50);
$$;
create or replace function public.notifications_unread()
returns int language sql stable security definer set search_path = public as $$
  select count(*)::int from public.notifications where owner = auth.uid() and not read; $$;
create or replace function public.mark_notifications_read()
returns void language sql security definer set search_path = public as $$
  update public.notifications set read = true where owner = auth.uid() and not read; $$;
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in ('list_notifications','notifications_unread','mark_notifications_read')
  loop execute format('revoke all on function %s from public, anon', f.sig); execute format('grant execute on function %s to authenticated', f.sig); end loop;
end $$;
create or replace function public.create_comment(p_post uuid, p_body text)
returns uuid language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); b text := btrim(p_body); nid uuid; recent int; pauthor uuid;
begin
  if me is null then raise exception 'No autenticado' using errcode='28000'; end if;
  if not exists (select 1 from public.posts where id = p_post and not hidden) then raise exception 'Esa publicacion no existe' using errcode='P0001'; end if;
  if length(b) < 1 then raise exception 'Escribe un comentario' using errcode='P0001'; end if;
  if length(b) > 300 then raise exception 'Maximo 300 caracteres' using errcode='P0001'; end if;
  select count(*) into recent from public.post_comments where author = me and created_at > now() - interval '1 hour';
  if recent >= 40 then raise exception 'Demasiados comentarios en la ultima hora. Espera un poco.' using errcode='P0001'; end if;
  insert into public.post_comments(post, author, body) values (p_post, me, b) returning id into nid;
  update public.posts set reply_count = reply_count + 1 where id = p_post;
  select author into pauthor from public.posts where id = p_post;
  perform public._notify(pauthor, 'comment', 'post', p_post, me);
  return nid;
end $$;
create or replace function public.create_reply(p_thread uuid, p_body text)
returns uuid language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); b text := btrim(p_body); nid uuid; recent int; tauthor uuid;
begin
  if me is null then raise exception 'No autenticado' using errcode='28000'; end if;
  if not exists (select 1 from public.forum_threads where id = p_thread and not hidden) then raise exception 'Ese tema no existe' using errcode='P0001'; end if;
  if length(b) < 1 then raise exception 'Escribe una respuesta' using errcode='P0001'; end if;
  if length(b) > 2000 then raise exception 'Maximo 2000 caracteres' using errcode='P0001'; end if;
  select count(*) into recent from public.forum_replies where author = me and created_at > now() - interval '1 hour';
  if recent >= 40 then raise exception 'Demasiadas respuestas en la ultima hora. Espera un poco.' using errcode='P0001'; end if;
  insert into public.forum_replies(thread, author, body) values (p_thread, me, b) returning id into nid;
  update public.forum_threads set reply_count = reply_count + 1, last_at = now() where id = p_thread;
  select author into tauthor from public.forum_threads where id = p_thread;
  perform public._notify(tauthor, 'reply', 'thread', p_thread, me);
  return nid;
end $$;
create or replace function public.toggle_like(p_kind text, p_id uuid)
returns table(likes int, liked boolean)
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); now_liked boolean; owner_id uuid;
begin
  if me is null then raise exception 'No autenticado' using errcode='28000'; end if;
  if p_kind not in ('post','comment','thread','reply') then raise exception 'Tipo invalido'; end if;
  if not public._likeable_exists(p_kind, p_id) then raise exception 'No existe' using errcode='P0001'; end if;
  if exists (select 1 from public.content_likes where kind=p_kind and target=p_id and liker=me) then
    delete from public.content_likes where kind=p_kind and target=p_id and liker=me; now_liked := false;
  else
    insert into public.content_likes(kind,target,liker) values (p_kind,p_id,me) on conflict do nothing; now_liked := true;
    select case p_kind
      when 'post' then (select author from public.posts where id=p_id)
      when 'comment' then (select author from public.post_comments where id=p_id)
      when 'thread' then (select author from public.forum_threads where id=p_id)
      when 'reply' then (select author from public.forum_replies where id=p_id) end into owner_id;
    perform public._notify(owner_id, 'like', p_kind, p_id, me);
  end if;
  return query select (select count(*)::int from public.content_likes where kind=p_kind and target=p_id), now_liked;
end $$;
-- list_notifications con ref_kind:
drop function if exists public.list_notifications(int);
create or replace function public.list_notifications(p_limit int default 30)
returns table(id uuid, kind text, ref_kind text, actor_name text, likers int, nav_kind text, nav_id uuid, title text, read boolean, at timestamptz)
language sql stable security definer set search_path = public as $$
  select n.id, n.kind, n.ref_kind,
    (select username from public.profiles where id = n.actor) as actor_name,
    case when n.kind='like' then (select count(*)::int from public.content_likes cl where cl.kind=n.ref_kind and cl.target=n.ref_id) end as likers,
    case n.ref_kind when 'thread' then 'thread' when 'reply' then 'thread' else 'post' end as nav_kind,
    case n.ref_kind
      when 'post' then n.ref_id when 'comment' then (select post from public.post_comments where id=n.ref_id)
      when 'thread' then n.ref_id when 'reply' then (select thread from public.forum_replies where id=n.ref_id) end as nav_id,
    case n.ref_kind
      when 'thread' then (select title from public.forum_threads where id=n.ref_id)
      when 'reply' then (select t.title from public.forum_threads t join public.forum_replies r on r.thread=t.id where r.id=n.ref_id) end as title,
    n.read, greatest(n.created_at, n.updated_at) as at
  from public.notifications n where n.owner = auth.uid()
  order by greatest(n.created_at, n.updated_at) desc limit least(coalesce(p_limit,30),50);
$$;
revoke all on function public.list_notifications(int) from public, anon;
grant execute on function public.list_notifications(int) to authenticated;

-- ===================== Comunidad: push (notificar_comunidad) =====================
-- RPC protegida por secreto que entrega los datos de envío al edge function.
create or replace function public.comm_push_data(p_secret text, p_kind text, p_ref_id uuid, p_actor uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare owner_id uuid; res jsonb;
begin
  if p_secret is distinct from (select v from public.app_secrets where k='news_secret') then
    raise exception 'no autorizado' using errcode='P0001'; end if;
  if p_kind not in ('comment','reply') then return null; end if;
  owner_id := case p_kind
    when 'comment' then (select author from public.posts where id=p_ref_id and not hidden)
    when 'reply'   then (select author from public.forum_threads where id=p_ref_id and not hidden)
    else null end;
  if owner_id is null or owner_id = p_actor then return null; end if;
  select jsonb_build_object(
    'actor', (select username from public.profiles where id=p_actor),
    'vapid_public', (select v from public.app_secrets where k='vapid_public'),
    'vapid_private', (select v from public.app_secrets where k='vapid_private'),
    'subs', coalesce((select jsonb_agg(jsonb_build_object('endpoint',endpoint,'p256dh',p256dh,'auth',auth))
                      from public.push_subs where user_id=owner_id), '[]'::jsonb)
  ) into res;
  return res;
end $$;
revoke all on function public.comm_push_data(text,text,uuid,uuid) from public;
grant execute on function public.comm_push_data(text,text,uuid,uuid) to anon, authenticated;

-- ================================================================ rating Glicko-2 (dic-2026)
-- Reemplaza el Elo de K fijo por Glicko-2 (el sistema de Lichess) en todos los ratings con cuenta:
-- online por ritmo, Chess960, contra el bot por ritmo y problemas.
-- El rating sigue en las mismas columnas de profiles (r_*, b_*, r_960, pz_r); la desviación (RD) y la
-- volatilidad de cada rating se guardan en profiles.g2 = { clave: { rd, vol, at } }.
-- Claves: bala, blitz, rapidas, corr, 960, b_bala, b_blitz, b_rapidas, b_corr, pz.
-- Un rating es provisorio mientras su RD sea mayor que 110 (igual que Lichess).

alter table public.profiles add column if not exists g2 jsonb not null default '{}'::jsonb;

-- Estado actual (RD y volatilidad) de un rating. Si no existe, parte de la cantidad de partidas ya
-- jugadas con el Elo anterior. La RD crece con el tiempo sin jugar (de 50 a 350 en unos 2 años).
create or replace function public._g2_state(p_g2 jsonb, p_key text, p_games int, out rd float8, out vol float8)
language plpgsql stable set search_path = public, pg_temp as $$
declare e jsonb := p_g2 -> p_key; days float8;
begin
  if e is null then
    rd := greatest(90, 350 - 25 * coalesce(p_games, 0));
    vol := 0.09;
  else
    days := greatest(0, extract(epoch from now() - (e ->> 'at')::timestamptz) / 86400);
    rd := least(350, sqrt(power((e ->> 'rd')::float8, 2) + 164 * days));
    vol := (e ->> 'vol')::float8;
  end if;
end $$;

-- Una partida contra un rival (Glickman, "Example of the Glicko-2 system"), τ = 0.75.
-- Devuelve el cambio de rating (entero) y la nueva RD y volatilidad.
create or replace function public._g2_calc(p_r int, p_rd float8, p_vol float8, p_opp_r int, p_opp_rd float8, p_score numeric,
                                           out delta int, out rd float8, out vol float8)
language plpgsql immutable set search_path = public, pg_temp as $$
declare
  q constant float8 := 173.7178; tau constant float8 := 0.75; eps constant float8 := 0.000001;
  mu float8 := (p_r - 1500) / q; phi float8 := p_rd / q;
  muj float8 := (p_opp_r - 1500) / q; phij float8 := p_opp_rd / q;
  g float8; e float8; v float8; dlt float8; a float8; big_a float8; big_b float8; c float8;
  fa float8; fb float8; fc float8; k int; sig float8; phistar float8; phinew float8; munew float8; i int := 0;
begin
  g := 1 / sqrt(1 + 3 * phij * phij / (pi() * pi()));
  e := 1 / (1 + exp(-g * (mu - muj)));
  v := 1 / (g * g * e * (1 - e));
  dlt := v * g * (p_score - e);
  -- nueva volatilidad (método de Illinois)
  a := ln(p_vol * p_vol);
  big_a := a;
  if dlt * dlt > phi * phi + v then
    big_b := ln(dlt * dlt - phi * phi - v);
  else
    k := 1;
    while (exp(a - k * tau) * (dlt * dlt - phi * phi - v - exp(a - k * tau)) / (2 * power(phi * phi + v + exp(a - k * tau), 2))
           - (a - k * tau - a) / (tau * tau)) < 0 and k < 100 loop
      k := k + 1;
    end loop;
    big_b := a - k * tau;
  end if;
  fa := exp(big_a) * (dlt * dlt - phi * phi - v - exp(big_a)) / (2 * power(phi * phi + v + exp(big_a), 2)) - (big_a - a) / (tau * tau);
  fb := exp(big_b) * (dlt * dlt - phi * phi - v - exp(big_b)) / (2 * power(phi * phi + v + exp(big_b), 2)) - (big_b - a) / (tau * tau);
  while abs(big_b - big_a) > eps and i < 100 loop
    c := big_a + (big_a - big_b) * fa / (fb - fa);
    fc := exp(c) * (dlt * dlt - phi * phi - v - exp(c)) / (2 * power(phi * phi + v + exp(c), 2)) - (c - a) / (tau * tau);
    if fc * fb <= 0 then big_a := big_b; fa := fb; else fa := fa / 2; end if;
    big_b := c; fb := fc; i := i + 1;
  end loop;
  sig := least(0.1, exp(big_a / 2));
  phistar := sqrt(phi * phi + sig * sig);
  phinew := 1 / sqrt(1 / (phistar * phistar) + 1 / v);
  munew := mu + phinew * phinew * g * (p_score - e);
  delta := round(q * munew + 1500 - p_r)::int;
  rd := greatest(45, least(350, q * phinew));
  vol := sig;
end $$;

-- Guarda la RD y volatilidad nuevas de un rating.
create or replace function public._g2_save(p_user uuid, p_key text, p_rd float8, p_vol float8) returns void
language sql set search_path = public, pg_temp as $$
  update profiles set g2 = g2 || jsonb_build_object(p_key, jsonb_build_object('rd', round(p_rd::numeric, 2), 'vol', round(p_vol::numeric, 6), 'at', now()))
   where id = p_user
$$;

-- ---------------------------------------------------------------- partidas online (normal y 960)
create or replace function public._finish(p_game uuid, p_result text, p_reason text, p_rated boolean)
 returns void language plpgsql security definer set search_path to 'public' as $function$
declare g public.games; pw public.profiles; pb public.profiles; sw numeric; dw int := 0; db int := 0; v_rated boolean;
        cat text; k text; rw int; rb int; nw int; nb int; sw_ record; sb_ record; nwr record; nbr record;
begin
  select * into g from games where id = p_game for update;
  if g.status <> 'active' then return; end if;
  v_rated := p_rated and coalesce(array_length(g.sans, 1), 0) >= 2 and g.white is not null and g.black is not null;
  if v_rated then
    select * into pw from profiles where id = g.white for update;
    select * into pb from profiles where id = g.black for update;
    sw := case p_result when '1-0' then 1 when '0-1' then 0 else 0.5 end;
    if g.variant = '960' then
      k := '960'; rw := pw.r_960; rb := pb.r_960; nw := pw.g_960; nb := pb.g_960;
    else
      cat := _tc_cat(g.tc); k := cat;
      rw := case cat when 'bala' then pw.r_bala when 'blitz' then pw.r_blitz when 'rapidas' then pw.r_rapidas else pw.r_corr end;
      rb := case cat when 'bala' then pb.r_bala when 'blitz' then pb.r_blitz when 'rapidas' then pb.r_rapidas else pb.r_corr end;
      nw := case cat when 'bala' then pw.g_bala when 'blitz' then pw.g_blitz when 'rapidas' then pw.g_rapidas else pw.g_corr end;
      nb := case cat when 'bala' then pb.g_bala when 'blitz' then pb.g_blitz when 'rapidas' then pb.g_rapidas else pb.g_corr end;
    end if;
    -- ambos cálculos usan el estado previo de los dos jugadores
    select * into sw_ from _g2_state(pw.g2, k, nw);
    select * into sb_ from _g2_state(pb.g2, k, nb);
    select * into nwr from _g2_calc(rw, sw_.rd, sw_.vol, rb, sb_.rd, sw);
    select * into nbr from _g2_calc(rb, sb_.rd, sb_.vol, rw, sw_.rd, 1 - sw);
    dw := greatest(100, rw + nwr.delta) - rw;
    db := greatest(100, rb + nbr.delta) - rb;
    perform _g2_save(g.white, k, nwr.rd, nwr.vol);
    perform _g2_save(g.black, k, nbr.rd, nbr.vol);
    if g.variant = '960' then
      update profiles set r_960 = r_960 + dw, g_960 = g_960 + 1,
             w_960 = w_960 + (sw = 1)::int, d_960 = d_960 + (sw = 0.5)::int, l_960 = l_960 + (sw = 0)::int where id = g.white;
      update profiles set r_960 = r_960 + db, g_960 = g_960 + 1,
             w_960 = w_960 + (sw = 0)::int, d_960 = d_960 + (sw = 0.5)::int, l_960 = l_960 + (sw = 1)::int where id = g.black;
    else
      perform _apply_online(g.white, cat, dw, sw);
      perform _apply_online(g.black, cat, db, 1 - sw);
    end if;
  end if;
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
end $function$;

-- ---------------------------------------------------------------- contra el bot (RD del bot fija en 60)
create or replace function public.record_bot_game(p_sans text[], p_result text, p_reason text, p_color text, p_level integer, p_level_elo integer, p_tc text, p_opening_eco text, p_opening_name text, p_pgn text, p_client_id text DEFAULT NULL::text)
 returns games language plpgsql security definer set search_path to 'public' as $function$
declare me uuid := _require_me(); p public.profiles; g public.games; score numeric; d int := 0; v_rated boolean;
        cat text; r int; n int; recent int; lvl_elo int; st record; nr record;
begin
  if p_result not in ('1-0', '0-1', '1/2-1/2') or p_color not in ('w', 'b') then raise exception 'Datos inválidos'; end if;
  -- el ELO del rival se deriva del nivel en el servidor (no se confía en el cliente)
  lvl_elo := case p_level when 1 then 450 when 2 then 700 when 3 then 950 when 4 then 1150 when 5 then 1350
                          when 6 then 1600 when 7 then 1900 when 8 then 2200 when 9 then 2600 when 10 then 3000 end;
  if lvl_elo is null then raise exception 'Nivel inválido'; end if;
  perform _check_bot_payload(p_sans, p_reason, p_tc, p_opening_eco, p_opening_name, p_pgn, p_client_id, p_level);
  if p_client_id is not null then
    select * into g from games where owner = me and client_id = p_client_id;
    if found then return g; end if;
  end if;
  select count(*) into recent from games where owner = me and mode = 'bot' and created_at > now() - interval '1 day';
  if recent >= 150 then raise exception 'Límite diario de partidas contra el bot alcanzado' using errcode = 'P0001'; end if;
  cat := _tc_cat(p_tc);
  select * into p from profiles where id = me for update;
  r := case cat when 'bala' then p.b_bala when 'blitz' then p.b_blitz when 'rapidas' then p.b_rapidas else p.b_corr end;
  n := case cat when 'bala' then p.bg_bala when 'blitz' then p.bg_blitz when 'rapidas' then p.bg_rapidas else p.bg_corr end;
  score := case when p_result = '1/2-1/2' then 0.5 when (p_result = '1-0') = (p_color = 'w') then 1 else 0 end;
  v_rated := (coalesce(array_length(p_sans, 1), 0) >= 10 or p_reason = 'Jaque mate')
             and (select count(*) from games where owner = me and mode = 'bot' and rated and created_at > now() - interval '1 day') < 40;
  if v_rated then
    select * into st from _g2_state(p.g2, 'b_' || cat, n);
    select * into nr from _g2_calc(r, st.rd, st.vol, lvl_elo, 60, score);
    d := greatest(100, r + nr.delta) - r;
    perform _g2_save(me, 'b_' || cat, nr.rd, nr.vol);
    update profiles set
      b_bala    = case when cat = 'bala'    then b_bala + d    else b_bala end,
      b_blitz   = case when cat = 'blitz'   then b_blitz + d   else b_blitz end,
      b_rapidas = case when cat = 'rapidas' then b_rapidas + d else b_rapidas end,
      b_corr    = case when cat = 'corr'    then b_corr + d    else b_corr end,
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
          case when p_color = 'w' then r else lvl_elo end,
          case when p_color = 'b' then r else lvl_elo end,
          case when p_color = 'w' and v_rated then d end, case when p_color = 'b' and v_rated then d end,
          p_opening_eco, p_opening_name, p_pgn, now(), p_client_id)
  returning * into g;
  return g;
end $function$;

-- ---------------------------------------------------------------- problemas (RD del problema fija en 80)
create or replace function public.record_puzzle(p_id text, p_rating integer, p_ok boolean)
 returns json language plpgsql security definer set search_path to 'public' as $function$
declare me uuid := _require_me(); p public.profiles; d int := 0; n int; pr int; st record; nr record;
begin
  select rating into pr from puzzles where id = p_id;
  if pr is null then raise exception 'Problema desconocido' using errcode = 'P0001'; end if;
  select count(*) into n from puzzle_attempts where user_id = me and created_at > now() - interval '1 hour';
  if n >= 120 then raise exception 'Demasiados problemas seguidos: descansa un rato' using errcode = 'P0001'; end if;
  select * into p from profiles where id = me for update;
  if exists (select 1 from puzzle_attempts where user_id = me and puzzle_id = p_id) then
    return json_build_object('rating', p.pz_r, 'delta', 0, 'first', false);
  end if;
  select * into st from _g2_state(p.g2, 'pz', p.pz_g);
  select * into nr from _g2_calc(p.pz_r, st.rd, st.vol, pr, 80, case when p_ok then 1 else 0 end);
  d := greatest(100, p.pz_r + nr.delta) - p.pz_r;
  perform _g2_save(me, 'pz', nr.rd, nr.vol);
  insert into puzzle_attempts (user_id, puzzle_id, ok, rating_before, delta) values (me, p_id, p_ok, p.pz_r, d);
  update profiles set pz_r = pz_r + d, pz_g = pz_g + 1, pz_ok = pz_ok + p_ok::int where id = me;
  return json_build_object('rating', p.pz_r + d, 'delta', d, 'first', true);
end $function$;

-- las funciones internas no se pueden llamar desde la app
revoke all on function public._g2_state(jsonb, text, int) from public, anon, authenticated;
revoke all on function public._g2_calc(int, float8, float8, int, float8, numeric) from public, anon, authenticated;
revoke all on function public._g2_save(uuid, text, float8, float8) from public, anon, authenticated;

-- ================================================================ perfil público (dic-2026)
-- Datos públicos de un jugador: usuario, foto, fecha de ingreso, ratings online y de problemas
-- (con marca de provisorio según Glicko-2), récord online, relación con quien mira, historial
-- directo entre ambos y sus últimas partidas online terminadas.
-- No muestra el nombre real (display_name), el correo ni los ratings contra el bot.
-- Si alguno de los dos bloqueó al otro, el perfil no existe para quien mira.
create or replace function public.user_profile(p_username text)
returns json language plpgsql stable security definer set search_path = public as $$
declare me uuid := auth.uid(); p public.profiles; rel text := 'anon'; fr public.friendships; out json;
begin
  select * into p from profiles where lower(username) = lower(trim(leading '@' from coalesce(p_username, '')));
  if not found then return null; end if;
  if me is not null and me <> p.id and _blocked(me, p.id) then return null; end if;
  if me is not null then
    if me = p.id then rel := 'me';
    else
      select * into fr from friendships where a = least(me, p.id) and b = greatest(me, p.id);
      rel := case when not found then 'none' when fr.status = 'accepted' then 'friend'
                  when fr.requested_by = me then 'pending_out' else 'pending_in' end;
    end if;
  end if;
  select json_build_object(
    'id', p.id, 'username', p.username, 'avatar_url', p.avatar_url, 'since', p.created_at, 'relation', rel,
    'ratings', (select json_agg(json_build_object('key', k, 'r', r, 'g', g, 'prov', (select rd from _g2_state(p.g2, k, g)) > 110) order by ord)
                  from (values (1, 'bala', p.r_bala, p.g_bala), (2, 'blitz', p.r_blitz, p.g_blitz), (3, 'rapidas', p.r_rapidas, p.g_rapidas),
                               (4, 'corr', p.r_corr, p.g_corr), (5, '960', p.r_960, p.g_960), (6, 'pz', p.pz_r, p.pz_g)) v(ord, k, r, g)),
    'online', json_build_object('games', p.on_games, 'w', p.on_w, 'd', p.on_d, 'l', p.on_l),
    'h2h', case when rel in ('friend', 'none', 'pending_out', 'pending_in') then (
      select json_build_object(
        'w', count(*) filter (where (g.result = '1-0') = (g.white = me) and g.result <> '1/2-1/2'),
        'd', count(*) filter (where g.result = '1/2-1/2'),
        'l', count(*) filter (where (g.result = '1-0') = (g.white = p.id) and g.result <> '1/2-1/2'))
      from games g
      where g.mode in ('online', 'corr') and g.status = 'finished' and coalesce(g.reason, '') <> 'abort'
        and ((g.white = me and g.black = p.id) or (g.white = p.id and g.black = me))) end,
    'recent', (select coalesce(json_agg(x order by x.ended_at desc), '[]'::json) from (
      select g.id, g.ended_at, g.tc, g.variant, g.start_fen, g.result, g.reason, g.rated, g.sans, g.opening_name, g.opening_eco,
             case when g.white = p.id then 'w' else 'b' end as color,
             case when g.white = p.id then g.white_rating else g.black_rating end as rating,
             case when g.white = p.id then g.white_delta else g.black_delta end as delta,
             case when g.white = p.id then g.black_rating else g.white_rating end as opp_rating,
             (select o.username from profiles o where o.id = case when g.white = p.id then g.black else g.white end) as opp
        from games g
       where g.mode in ('online', 'corr') and g.status = 'finished' and coalesce(g.reason, '') <> 'abort'
         and (g.white = p.id or g.black = p.id)
       order by g.ended_at desc nulls last
       limit 15) x)
  ) into out;
  return out;
end $$;
revoke all on function public.user_profile(text) from public;
grant execute on function public.user_profile(text) to anon, authenticated;

-- ================================================================ perfil público v2: gráfico, aperturas y privacidad (dic-2026)
-- Foto solo para amigos; rating de problemas, lista de partidas y aperturas solo para el propio jugador.
create or replace function public.user_profile(p_username text)
returns json language plpgsql stable security definer set search_path = public as $$
declare me uuid := auth.uid(); p public.profiles; rel text := 'anon'; fr public.friendships; out json;
begin
  select * into p from profiles where lower(username) = lower(trim(leading '@' from coalesce(p_username, '')));
  if not found then return null; end if;
  if me is not null and me <> p.id and _blocked(me, p.id) then return null; end if;
  if me is not null then
    if me = p.id then rel := 'me';
    else
      select * into fr from friendships where a = least(me, p.id) and b = greatest(me, p.id);
      rel := case when not found then 'none' when fr.status = 'accepted' then 'friend'
                  when fr.requested_by = me then 'pending_out' else 'pending_in' end;
    end if;
  end if;
  select json_build_object(
    'id', p.id, 'username', p.username, 'since', p.created_at, 'relation', rel,
    -- según la política de privacidad: la foto solo la ven los amigos; el rating de problemas es privado;
    -- las partidas terminadas (lista y aperturas) solo las ve el propio jugador
    'avatar_url', case when rel in ('me', 'friend') then p.avatar_url end,
    'games_visible', rel = 'me',
    'ratings', (select json_agg(json_build_object('key', k, 'r', r, 'g', g, 'prov', (select rd from _g2_state(p.g2, k, g)) > 110) order by ord)
                  from (values (1, 'bala', p.r_bala, p.g_bala), (2, 'blitz', p.r_blitz, p.g_blitz), (3, 'rapidas', p.r_rapidas, p.g_rapidas),
                               (4, 'corr', p.r_corr, p.g_corr), (5, '960', p.r_960, p.g_960), (6, 'pz', p.pz_r, p.pz_g)) v(ord, k, r, g)
                 where k <> 'pz' or rel = 'me'),
    'online', json_build_object('games', p.on_games, 'w', p.on_w, 'd', p.on_d, 'l', p.on_l),
    'h2h', case when rel in ('friend', 'none', 'pending_out', 'pending_in') then (
      select json_build_object(
        'w', count(*) filter (where (g.result = '1-0') = (g.white = me) and g.result <> '1/2-1/2'),
        'd', count(*) filter (where g.result = '1/2-1/2'),
        'l', count(*) filter (where (g.result = '1-0') = (g.white = p.id) and g.result <> '1/2-1/2'))
      from games g
      where g.mode in ('online', 'corr') and g.status = 'finished' and coalesce(g.reason, '') <> 'abort'
        and ((g.white = me and g.black = p.id) or (g.white = p.id and g.black = me))) end,
    -- rating después de cada partida con rating (para el gráfico), últimas 300
    'history', (select coalesce(json_agg(json_build_object('c', c, 't', t, 'r', r) order by t), '[]'::json) from (
      select case when g.variant = '960' then '960' else _tc_cat(g.tc) end as c, g.ended_at as t,
             case when g.white = p.id then g.white_rating + g.white_delta else g.black_rating + g.black_delta end as r
        from games g
       where g.mode in ('online', 'corr') and g.status = 'finished' and g.rated and (g.white = p.id or g.black = p.id)
         and (g.variant is null or g.variant = '960') and g.ended_at is not null
       order by g.ended_at desc limit 300) h),
    -- aperturas más jugadas (familia, antes de los dos puntos) por color, con resultado
    'openings', case when rel <> 'me' then '[]'::json else (select coalesce(json_agg(o order by o.n desc, o.name), '[]'::json) from (
      select color, name, n, w, d, l from (
        select color, name, count(*)::int as n,
               count(*) filter (where sc = 1)::int as w, count(*) filter (where sc = 0.5)::int as d, count(*) filter (where sc = 0)::int as l,
               row_number() over (partition by color order by count(*) desc, name) as rk
          from (select case when g.white = p.id then 'w' else 'b' end as color, btrim(split_part(g.opening_name, ':', 1)) as name,
                       case when g.result = '1/2-1/2' then 0.5 when (g.result = '1-0') = (g.white = p.id) then 1 else 0 end as sc
                  from games g
                 where g.mode in ('online', 'corr') and g.status = 'finished' and coalesce(g.reason, '') <> 'abort'
                   and g.variant is null and g.opening_name is not null and (g.white = p.id or g.black = p.id)) z
         group by color, name) y
       where rk <= 4) o) end,
    'recent', case when rel <> 'me' then '[]'::json else (select coalesce(json_agg(x order by x.ended_at desc), '[]'::json) from (
      select g.id, g.ended_at, g.tc, g.variant, g.start_fen, g.result, g.reason, g.rated, g.sans, g.opening_name, g.opening_eco,
             case when g.white = p.id then 'w' else 'b' end as color,
             case when g.white = p.id then g.white_rating else g.black_rating end as rating,
             case when g.white = p.id then g.white_delta else g.black_delta end as delta,
             case when g.white = p.id then g.black_rating else g.white_rating end as opp_rating,
             (select o.username from profiles o where o.id = case when g.white = p.id then g.black else g.white end) as opp
        from games g
       where g.mode in ('online', 'corr') and g.status = 'finished' and coalesce(g.reason, '') <> 'abort'
         and (g.white = p.id or g.black = p.id)
       order by g.ended_at desc nulls last
       limit 15) x) end
  ) into out;
  return out;
end $$;
revoke all on function public.user_profile(text) from public;
grant execute on function public.user_profile(text) to anon, authenticated;

-- ================================================================ mensajes directos (dic-2026)
-- Conversaciones privadas entre amigos. Cada mensaje guarda el par (a < b) de la conversación.
-- Solo se puede escribir a amigos y nunca si alguno bloqueó al otro; lo ya conversado se sigue
-- pudiendo leer. Límite: 20 mensajes por minuto y 400 por día. Al borrar una cuenta se borran sus conversaciones.
create table if not exists public.dm_messages (
  id bigint generated always as identity primary key,
  a uuid not null references public.profiles(id) on delete cascade,
  b uuid not null references public.profiles(id) on delete cascade,
  sender uuid not null references public.profiles(id) on delete cascade,
  body text not null check (length(body) between 1 and 1000),
  created_at timestamptz not null default now(),
  check (a < b), check (sender = a or sender = b)
);
create index if not exists dm_pair on public.dm_messages (a, b, id desc);
create index if not exists dm_b on public.dm_messages (b, id desc);
create index if not exists dm_sender on public.dm_messages (sender, created_at);
alter table public.dm_messages enable row level security;
drop policy if exists dm_read on public.dm_messages;
create policy dm_read on public.dm_messages for select to authenticated
  using ((select auth.uid()) = a or (select auth.uid()) = b);
grant select on public.dm_messages to authenticated;
grant select, insert, update, delete on public.dm_messages to service_role;

-- hasta qué mensaje leyó cada uno en cada conversación
create table if not exists public.dm_reads (
  user_id uuid not null references public.profiles(id) on delete cascade,
  other uuid not null references public.profiles(id) on delete cascade,
  last_id bigint not null default 0,
  primary key (user_id, other)
);
alter table public.dm_reads enable row level security;
grant select, insert, update, delete on public.dm_reads to service_role;

do $$ begin
  begin alter publication supabase_realtime add table public.dm_messages; exception when duplicate_object then null; end;
end $$;

create or replace function public.dm_send(p_to uuid, p_body text) returns json
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); t text := btrim(p_body); n int; m public.dm_messages;
begin
  if p_to is null or p_to = me or not exists (select 1 from profiles where id = p_to) then raise exception 'Usuario inválido' using errcode = 'P0001'; end if;
  if t is null or length(t) = 0 then raise exception 'Mensaje vacío' using errcode = 'P0001'; end if;
  if length(t) > 1000 then raise exception 'Mensaje muy largo (máximo 1000 caracteres)' using errcode = 'P0001'; end if;
  if _blocked(me, p_to) then raise exception 'No puedes enviar mensajes a este usuario' using errcode = 'P0001'; end if;
  if not _is_friend(me, p_to) then raise exception 'Solo puedes escribirles a tus amigos' using errcode = 'P0001'; end if;
  select count(*) into n from dm_messages where sender = me and created_at > now() - interval '1 minute';
  if n >= 20 then raise exception 'Vas muy rápido: espera un poco' using errcode = 'P0001'; end if;
  select count(*) into n from dm_messages where sender = me and created_at > now() - interval '1 day';
  if n >= 400 then raise exception 'Llegaste al límite de mensajes de hoy' using errcode = 'P0001'; end if;
  insert into dm_messages (a, b, sender, body) values (least(me, p_to), greatest(me, p_to), me, t) returning * into m;
  insert into dm_reads (user_id, other, last_id) values (me, p_to, m.id)
    on conflict (user_id, other) do update set last_id = greatest(dm_reads.last_id, excluded.last_id);
  return json_build_object('id', m.id, 'sender', m.sender, 'body', m.body, 'created_at', m.created_at);
end $$;

-- mensajes de una conversación: los más recientes (o los anteriores a p_before, o los posteriores a p_after)
create or replace function public.dm_get(p_other uuid, p_before bigint default null, p_after bigint default null, p_limit int default 50)
returns table (id bigint, sender uuid, body text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select x.id, x.sender, x.body, x.created_at from (
    select m.id, m.sender, m.body, m.created_at from dm_messages m
     where m.a = least(auth.uid(), p_other) and m.b = greatest(auth.uid(), p_other) and auth.uid() is not null
       and (p_before is null or m.id < p_before) and (p_after is null or m.id > p_after)
     order by m.id desc limit least(greatest(coalesce(p_limit, 50), 1), 100)) x
  order by x.id
$$;

create or replace function public.dm_mark_read(p_other uuid) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); last bigint;
begin
  select max(id) into last from dm_messages where a = least(me, p_other) and b = greatest(me, p_other);
  if last is null then return; end if;
  insert into dm_reads (user_id, other, last_id) values (me, p_other, last)
    on conflict (user_id, other) do update set last_id = greatest(dm_reads.last_id, excluded.last_id);
end $$;

-- lista de conversaciones con el último mensaje y cuántos no leídos
create or replace function public.dm_threads()
returns table (other uuid, username text, avatar_url text, last_id bigint, last_body text, last_sender uuid, last_at timestamptz,
               unread int, can_send boolean)
language sql stable security definer set search_path = public as $$
  with me as (select auth.uid() as id),
  pairs as (
    select case when m.a = me.id then m.b else m.a end as other, max(m.id) as last_id
      from dm_messages m, me where me.id in (m.a, m.b) group by 1)
  select p.other, pr.username, pr.avatar_url, p.last_id, lm.body, lm.sender, lm.created_at,
         (select count(*)::int from dm_messages u, me
           where u.a = least(me.id, p.other) and u.b = greatest(me.id, p.other) and u.sender = p.other
             and u.id > coalesce((select r.last_id from dm_reads r where r.user_id = me.id and r.other = p.other), 0)),
         (select _is_friend(me.id, p.other) and not _blocked(me.id, p.other) from me)
    from pairs p join profiles pr on pr.id = p.other join dm_messages lm on lm.id = p.last_id
   order by p.last_id desc
   limit 100
$$;

create or replace function public.dm_unread() returns int
language sql stable security definer set search_path = public as $$
  select coalesce(sum(unread), 0)::int from dm_threads()
$$;

do $$ declare f text; begin
  foreach f in array array['public.dm_send(uuid,text)', 'public.dm_get(uuid,bigint,bigint,integer)', 'public.dm_mark_read(uuid)', 'public.dm_threads()', 'public.dm_unread()'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- ================================================================ perfil público v3: partidas online terminadas públicas (dic-2026)
create or replace function public.user_profile(p_username text)
returns json language plpgsql stable security definer set search_path = public as $$
declare me uuid := auth.uid(); p public.profiles; rel text := 'anon'; fr public.friendships; out json;
begin
  select * into p from profiles where lower(username) = lower(trim(leading '@' from coalesce(p_username, '')));
  if not found then return null; end if;
  if me is not null and me <> p.id and _blocked(me, p.id) then return null; end if;
  if me is not null then
    if me = p.id then rel := 'me';
    else
      select * into fr from friendships where a = least(me, p.id) and b = greatest(me, p.id);
      rel := case when not found then 'none' when fr.status = 'accepted' then 'friend'
                  when fr.requested_by = me then 'pending_out' else 'pending_in' end;
    end if;
  end if;
  select json_build_object(
    'id', p.id, 'username', p.username, 'since', p.created_at, 'relation', rel,
    -- según la política de privacidad: la foto solo la ven los amigos; el rating de problemas es privado;
    -- las partidas online terminadas (lista y aperturas) son públicas, como en Lichess
    'avatar_url', case when rel in ('me', 'friend') then p.avatar_url end,
    'games_visible', true,
    'ratings', (select json_agg(json_build_object('key', k, 'r', r, 'g', g, 'prov', (select rd from _g2_state(p.g2, k, g)) > 110) order by ord)
                  from (values (1, 'bala', p.r_bala, p.g_bala), (2, 'blitz', p.r_blitz, p.g_blitz), (3, 'rapidas', p.r_rapidas, p.g_rapidas),
                               (4, 'corr', p.r_corr, p.g_corr), (5, '960', p.r_960, p.g_960), (6, 'pz', p.pz_r, p.pz_g)) v(ord, k, r, g)
                 where k <> 'pz' or rel = 'me'),
    'online', json_build_object('games', p.on_games, 'w', p.on_w, 'd', p.on_d, 'l', p.on_l),
    'h2h', case when rel in ('friend', 'none', 'pending_out', 'pending_in') then (
      select json_build_object(
        'w', count(*) filter (where (g.result = '1-0') = (g.white = me) and g.result <> '1/2-1/2'),
        'd', count(*) filter (where g.result = '1/2-1/2'),
        'l', count(*) filter (where (g.result = '1-0') = (g.white = p.id) and g.result <> '1/2-1/2'))
      from games g
      where g.mode in ('online', 'corr') and g.status = 'finished' and coalesce(g.reason, '') <> 'abort'
        and ((g.white = me and g.black = p.id) or (g.white = p.id and g.black = me))) end,
    -- rating después de cada partida con rating (para el gráfico), últimas 300
    'history', (select coalesce(json_agg(json_build_object('c', c, 't', t, 'r', r) order by t), '[]'::json) from (
      select case when g.variant = '960' then '960' else _tc_cat(g.tc) end as c, g.ended_at as t,
             case when g.white = p.id then g.white_rating + g.white_delta else g.black_rating + g.black_delta end as r
        from games g
       where g.mode in ('online', 'corr') and g.status = 'finished' and g.rated and (g.white = p.id or g.black = p.id)
         and (g.variant is null or g.variant = '960') and g.ended_at is not null
       order by g.ended_at desc limit 300) h),
    -- aperturas más jugadas (familia, antes de los dos puntos) por color, con resultado
    'openings', (select coalesce(json_agg(o order by o.n desc, o.name), '[]'::json) from (
      select color, name, n, w, d, l from (
        select color, name, count(*)::int as n,
               count(*) filter (where sc = 1)::int as w, count(*) filter (where sc = 0.5)::int as d, count(*) filter (where sc = 0)::int as l,
               row_number() over (partition by color order by count(*) desc, name) as rk
          from (select case when g.white = p.id then 'w' else 'b' end as color, btrim(split_part(g.opening_name, ':', 1)) as name,
                       case when g.result = '1/2-1/2' then 0.5 when (g.result = '1-0') = (g.white = p.id) then 1 else 0 end as sc
                  from games g
                 where g.mode in ('online', 'corr') and g.status = 'finished' and coalesce(g.reason, '') <> 'abort'
                   and g.variant is null and g.opening_name is not null and (g.white = p.id or g.black = p.id)) z
         group by color, name) y
       where rk <= 4) o),
    'recent', (select coalesce(json_agg(x order by x.ended_at desc), '[]'::json) from (
      select g.id, g.ended_at, g.tc, g.variant, g.start_fen, g.result, g.reason, g.rated, g.sans, g.opening_name, g.opening_eco,
             case when g.white = p.id then 'w' else 'b' end as color,
             case when g.white = p.id then g.white_rating else g.black_rating end as rating,
             case when g.white = p.id then g.white_delta else g.black_delta end as delta,
             case when g.white = p.id then g.black_rating else g.white_rating end as opp_rating,
             (select o.username from profiles o where o.id = case when g.white = p.id then g.black else g.white end) as opp
        from games g
       where g.mode in ('online', 'corr') and g.status = 'finished' and coalesce(g.reason, '') <> 'abort'
         and (g.white = p.id or g.black = p.id)
       order by g.ended_at desc nulls last
       limit 15) x)
  ) into out;
  return out;
end $$;
revoke all on function public.user_profile(text) from public;
grant execute on function public.user_profile(text) to anon, authenticated;

-- ================================================================ problemas de Lichess (dic-2026)
-- 15.711 problemas de la base abierta de Lichess (CC0), filtrados por: desviación de rating <= 80,
-- popularidad >= 80, >= 1.000 intentos (400 sobre 2.000), sin turnos propios con una sola jugada legal,
-- primera jugada con 3 o más opciones, y como máximo 40% de problemas de una jugada bajo 1.100.
-- Los datos están en supabase/data/puzzles-lichess.json: [id, fen, jugadas, rating, intentos, popularidad, temas, apertura].
-- Se cargaron una vez con la extensión http (ya desactivada). Los problemas propios antiguos quedan inactivos.
alter table public.puzzles add column if not exists fen text;
alter table public.puzzles add column if not exists moves text[];
alter table public.puzzles add column if not exists themes text[] not null default '{}';
alter table public.puzzles add column if not exists plays int;
alter table public.puzzles add column if not exists popularity int;
alter table public.puzzles add column if not exists opening text;
alter table public.puzzles add column if not exists source text not null default 'propio';
alter table public.puzzles add column if not exists active boolean not null default true;
update public.puzzles set active = false where source = 'propio';
create index if not exists puzzles_active_rating on public.puzzles (active, rating);
create index if not exists puzzles_themes on public.puzzles using gin (themes);

create or replace function public.next_puzzles(p_rating int default null, p_count int default 5, p_theme text default null, p_exclude text[] default '{}')
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare me uuid := auth.uid(); r int; w int; out jsonb; n int := least(greatest(coalesce(p_count, 5), 1), 20);
begin
  r := coalesce(p_rating, (select pz_r from profiles where id = me), 1200);
  foreach w in array array[75, 150, 300, 600, 3000] loop
    select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'fen', x.fen, 'moves', x.moves, 'r', x.rating, 'themes', x.themes, 'opening', x.opening)), '[]'::jsonb)
      into out
      from (select p.id, p.fen, p.moves, p.rating, p.themes, p.opening from puzzles p
             where p.active and p.rating between r - w and r + w
               and (p_theme is null or p.themes @> array[p_theme])
               and not (p.id = any(coalesce(p_exclude, '{}')))
               and (me is null or not exists (select 1 from puzzle_attempts a where a.user_id = me and a.puzzle_id = p.id))
             order by random() limit n) x;
    if jsonb_array_length(out) > 0 then return out; end if;
  end loop;
  return out;
end $$;

create or replace function public.daily_puzzle()
returns jsonb language sql stable security definer set search_path = public as $$
  with pool as (select id, fen, moves, rating, themes, opening, row_number() over (order by id) - 1 as k, count(*) over () as c
                  from puzzles where active and rating between 1300 and 1900 and popularity >= 90 and plays >= 5000)
  select jsonb_build_object('id', id, 'fen', fen, 'moves', moves, 'r', rating, 'themes', themes, 'opening', opening)
    from pool
   where k = ((((now() at time zone 'America/Santiago')::date - date '2026-01-01') * 7919) % c)
$$;

revoke all on function public.next_puzzles(int, int, text, text[]) from public;
revoke all on function public.daily_puzzle() from public;
grant execute on function public.next_puzzles(int, int, text, text[]) to anon, authenticated;
grant execute on function public.daily_puzzle() to anon, authenticated;

-- ================================================================ partidas importadas en la cuenta (dic-2026)
-- Antes las importadas de chess.com/Lichess quedaban solo en el navegador (en iPhone, Safari y la app instalada
-- no comparten almacenamiento). Ahora, con cuenta, se guardan también aquí. Solo las ve su dueño; máximo 600.
create table if not exists public.ext_games (
  user_id uuid not null references public.profiles(id) on delete cascade,
  id text not null,
  src text not null,
  played_at timestamptz not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists ext_games_user_date on public.ext_games (user_id, played_at desc);
alter table public.ext_games enable row level security;
grant select, insert, update, delete on public.ext_games to service_role;

create or replace function public.ext_save(p_games jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); n int;
begin
  if jsonb_typeof(p_games) <> 'array' or jsonb_array_length(p_games) > 200 then raise exception 'Datos inválidos' using errcode = 'P0001'; end if;
  insert into ext_games (user_id, id, src, played_at, data)
  select me, left(e->>'id', 80), left(coalesce(e->>'src', '?'), 20), to_timestamp(coalesce((e->>'date')::bigint, 0) / 1000.0), e
    from jsonb_array_elements(p_games) e
   where e->>'id' ~ '^(cc|li):' and length(e::text) <= 30000 and jsonb_typeof(e->'sans') = 'array'
  on conflict (user_id, id) do update set data = excluded.data, updated_at = now();
  get diagnostics n = row_count;
  delete from ext_games where user_id = me and id in (
    select id from ext_games where user_id = me order by played_at desc offset 600);
  return n;
end $$;

create or replace function public.ext_list() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(data order by played_at desc), '[]'::jsonb)
    from (select data, played_at from ext_games where user_id = auth.uid() order by played_at desc limit 600) x
$$;

create or replace function public.ext_clear() returns void
language sql security definer set search_path = public as $$
  delete from ext_games where user_id = auth.uid()
$$;

do $$ declare f text; begin
  foreach f in array array['public.ext_save(jsonb)', 'public.ext_list()', 'public.ext_clear()'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- ================================================================ sugerencias al buscar jugadores (dic-2026)
create extension if not exists pg_trgm with schema extensions;
create index if not exists profiles_username_trgm on public.profiles using gin (lower(username) extensions.gin_trgm_ops);

create or replace function public.search_users(p_q text, p_limit int default 8)
returns table (id uuid, username text, avatar_url text, r_blitz int, relation text)
language plpgsql stable security definer set search_path = public, extensions as $$
declare me uuid := _require_me(); q text := lower(btrim(trim(leading '@' from coalesce(p_q, ''))));
begin
  if length(q) < 2 then return; end if;
  q := replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_');
  return query
  select p.id, p.username,
         case when f.status = 'accepted' then p.avatar_url end,
         p.r_blitz,
         case when f.a is null then 'none' when f.status = 'accepted' then 'friend' when f.requested_by = me then 'pending_out' else 'pending_in' end
    from profiles p
    left join friendships f on f.a = least(me, p.id) and f.b = greatest(me, p.id)
   where p.id <> me and lower(p.username) like '%' || q || '%' and not _blocked(me, p.id)
   order by (lower(p.username) like q || '%') desc, length(p.username), lower(p.username)
   limit least(greatest(coalesce(p_limit, 8), 1), 15);
end $$;
revoke all on function public.search_users(text, int) from public, anon;
grant execute on function public.search_users(text, int) to authenticated;

-- ================================================================ chat de partida: más reacciones con emojis (dic-2026)
create or replace function public.send_chat(p_game uuid, p_text text)
 returns void language plpgsql security definer set search_path to 'public' as $function$
declare me uuid := _require_me(); g public.games; other uuid; n int; t text := btrim(p_text);
begin
  select * into g from games where id = p_game;
  if not found or me not in (g.white, g.black) then raise exception 'Partida no encontrada'; end if;
  if t is null or length(t) = 0 or length(t) > 80 then raise exception 'Mensaje inválido'; end if;
  other := case when me = g.white then g.black else g.white end;
  if _blocked(me, other) then raise exception 'No puedes enviar mensajes a este usuario' using errcode = 'P0001'; end if;
  if t not in ('👍', '😮', '😅', '🔥', '🤝', '😂', '😱', '👏', '🙏', '😎', '🤔', '😬', '👋', '♟️', '¡Buena!', 'Gracias', 'Buena partida', 'Uf…', 'Revancha?')
     and not _is_friend(me, other) then
    raise exception 'Con rivales que no son tus amigos solo puedes usar reacciones' using errcode = 'P0001';
  end if;
  select count(*) into n from game_chat where user_id = me and created_at > now() - interval '1 minute';
  if n >= 12 then raise exception 'Vas muy rápido: espera un poco' using errcode = 'P0001'; end if;
  insert into game_chat (game_id, user_id, text) values (p_game, me, t);
end $function$;
-- ================================================================ tiempo real por canales privados (dic-2026)
-- Antes cada app escuchaba "cambios de tablas" (postgres_changes): por cada cambio, Realtime revisa los
-- permisos de cada suscriptor, y eso escala mal con muchas partidas. Ahora la base envía mensajes
-- ("broadcast") a canales privados:
--   game:<id>  → la fila de la partida tras cada cambio ('row') y los mensajes del chat ('chat')
--   user:<id>  → avisos para la bandeja ('inbox') y mensajes directos ('dm')
-- Quién puede escuchar se revisa una sola vez al unirse al canal (políticas en realtime.messages).

-- permisos para escuchar: una partida si se puede leer (jugadores o amigos que la miran en vivo), y el canal propio

create or replace function public._rt_user(p_user uuid, p_event text, p_payload jsonb default '{}'::jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_user is not null then perform realtime.send(p_payload, p_event, 'user:' || p_user, true); end if;
end $$;

-- partidas online y por correspondencia
create or replace function public._rt_games() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform realtime.send(to_jsonb(new) - 'pgn' - 'analysis', 'row', 'game:' || new.id, true);
  if tg_op = 'INSERT' or new.status is distinct from old.status or new.draw_offer is distinct from old.draw_offer
     or new.rematch_offer is distinct from old.rematch_offer or new.rematch_game is distinct from old.rematch_game
     or (new.mode = 'corr' and coalesce(array_length(new.sans, 1), 0) is distinct from coalesce(array_length(old.sans, 1), 0)) then
    perform _rt_user(new.white, 'inbox');
    perform _rt_user(new.black, 'inbox');
  end if;
  return null;
end $$;
drop trigger if exists games_rt on public.games;
create trigger games_rt after insert or update on public.games
  for each row when (new.mode in ('online', 'corr')) execute function public._rt_games();

create or replace function public._rt_chat() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform realtime.send(jsonb_build_object('id', new.id, 'user_id', new.user_id, 'text', new.text, 'created_at', new.created_at),
                        'chat', 'game:' || new.game_id, true);
  return null;
end $$;
drop trigger if exists game_chat_rt on public.game_chat;
create trigger game_chat_rt after insert on public.game_chat for each row execute function public._rt_chat();

create or replace function public._rt_challenges() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record := coalesce(new, old);
begin
  perform _rt_user(r.from_id, 'inbox');
  perform _rt_user(r.to_id, 'inbox');
  return null;
end $$;
drop trigger if exists challenges_rt on public.challenges;
create trigger challenges_rt after insert or update or delete on public.challenges for each row execute function public._rt_challenges();

create or replace function public._rt_friendships() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record := coalesce(new, old);
begin
  perform _rt_user(r.a, 'inbox');
  perform _rt_user(r.b, 'inbox');
  return null;
end $$;
drop trigger if exists friendships_rt on public.friendships;
create trigger friendships_rt after insert or update or delete on public.friendships for each row execute function public._rt_friendships();

create or replace function public._rt_dm() returns trigger
language plpgsql security definer set search_path = public as $$
declare p jsonb := jsonb_build_object('id', new.id, 'a', new.a, 'b', new.b, 'sender', new.sender, 'body', new.body, 'created_at', new.created_at);
begin
  perform _rt_user(new.a, 'dm', p);
  perform _rt_user(new.b, 'dm', p);
  return null;
end $$;
drop trigger if exists dm_messages_rt on public.dm_messages;
create trigger dm_messages_rt after insert on public.dm_messages for each row execute function public._rt_dm();

revoke all on function public._rt_user(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public._rt_games() from public, anon, authenticated;
revoke all on function public._rt_chat() from public, anon, authenticated;
revoke all on function public._rt_challenges() from public, anon, authenticated;
revoke all on function public._rt_friendships() from public, anon, authenticated;
revoke all on function public._rt_dm() from public, anon, authenticated;

-- quién puede escuchar el canal de una partida: jugadores, o amigos mientras está en curso
create or replace function public.rt_can_listen_game(p_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from games g
     where g.id = p_id and g.mode in ('online', 'corr')
       and ((select auth.uid()) in (g.white, g.black)
            or (g.status = 'active' and (_is_friend((select auth.uid()), g.white) or _is_friend((select auth.uid()), g.black)))))
$$;
revoke all on function public.rt_can_listen_game(uuid) from public, anon;
grant execute on function public.rt_can_listen_game(uuid) to authenticated;

drop policy if exists rt_listen on realtime.messages;
create policy rt_listen on realtime.messages for select to authenticated using (
  realtime.messages.extension = 'broadcast' and (
    realtime.topic() = 'user:' || (select auth.uid())::text
    or (realtime.topic() ~ '^game:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        and public.rt_can_listen_game(substring(realtime.topic() from 6)::uuid))
  )
);

-- ================================================================ barrido de partidas sin cerrar (dic-2026)
-- Cada minuto (pg_cron): pierde por tiempo quien lleva más de 30 s con el reloj en cero; se anulan las
-- partidas online sin primera jugada de cada lado a los 3 minutos; vence la correspondencia con 1 h de margen.
create or replace function public._sweep_games() returns int
language plpgsql security definer set search_path = public as $$
declare g record; n int; turn text; left_ms int; done int := 0;
begin
  for g in
    select * from games
     where status = 'active' and mode in ('online', 'corr')
       and coalesce(last_move_at, created_at) < now() - interval '30 seconds'
     order by coalesce(last_move_at, created_at)
     limit 500
     for update skip locked
  loop
    n := coalesce(array_length(g.sans, 1), 0);
    turn := case when n % 2 = 0 then 'w' else 'b' end;
    if g.mode = 'online' then
      if n < 2 and coalesce(g.last_move_at, g.created_at) < now() - interval '3 minutes' then
        perform _finish(g.id, '1/2-1/2', 'abort', false); done := done + 1;
      elsif g.base_ms is not null and n >= 1 then
        left_ms := case when turn = 'w' then g.white_ms else g.black_ms end
                   - (extract(epoch from (now() - g.last_move_at)) * 1000)::int;
        if left_ms < -30000 then
          perform _finish(g.id, case when turn = 'w' then '0-1' else '1-0' end, 'time', true); done := done + 1;
        end if;
      end if;
    elsif g.mode = 'corr' and g.corr_days is not null
          and coalesce(g.last_move_at, g.created_at) + make_interval(days => g.corr_days) < now() - interval '1 hour' then
      if n < 2 then perform _finish(g.id, '1/2-1/2', 'abort', false);
      else perform _finish(g.id, case when turn = 'w' then '0-1' else '1-0' end, 'time', true); end if;
      done := done + 1;
    end if;
  end loop;
  return done;
end $$;
revoke all on function public._sweep_games() from public, anon, authenticated;
create index if not exists games_active_sweep on public.games (coalesce(last_move_at, created_at)) where status = 'active';
select cron.unschedule(jobid) from cron.job where jobname = 'jaque-barrido-partidas';
select cron.schedule('jaque-barrido-partidas', '* * * * *', 'select public._sweep_games()');

-- índices de claves foráneas (recomendados por el asesor de rendimiento)
create index if not exists content_likes_liker on public.content_likes (liker);
create index if not exists content_reports_reporter on public.content_reports (reporter);
create index if not exists dm_reads_other on public.dm_reads (other);
create index if not exists forum_replies_author on public.forum_replies (author);
create index if not exists forum_threads_author on public.forum_threads (author);
create index if not exists notifications_actor on public.notifications (actor);
create index if not exists post_comments_author on public.post_comments (author);
create index if not exists post_likes_liker on public.post_likes (liker);
create index if not exists posts_author on public.posts (author);
create index if not exists tournaments_created_by on public.tournaments (created_by);

-- ================================================================ enganche: bienvenida, misiones, recordatorios, invitaciones, métricas (dic-2026)
-- ================================================================ enganche de usuarios nuevos (dic-2026)

-- ---------------------------------------------------------------- medición: días activos y eventos
create table if not exists public.user_days (
  user_id uuid not null references public.profiles(id) on delete cascade,
  day date not null,
  primary key (user_id, day)
);
alter table public.user_days enable row level security;
grant select, insert, update, delete on public.user_days to service_role;

create table if not exists public.events (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null,
  props jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists events_user on public.events (user_id, created_at);
create index if not exists events_name on public.events (name, created_at);
alter table public.events enable row level security;
grant select, insert, update, delete on public.events to service_role;

-- marca el día como activo (una vez por día, hora de Chile)
create or replace function public.touch_day() returns void
language sql security definer set search_path = public as $$
  insert into user_days (user_id, day) select auth.uid(), (now() at time zone 'America/Santiago')::date
   where auth.uid() is not null on conflict do nothing
$$;

-- registra un evento de producto (lista cerrada de nombres, máx. 300 por día)
create or replace function public.track(p_name text, p_props jsonb default '{}'::jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me();
begin
  if p_name not in ('onboarding_level', 'onboarding_start', 'first_win', 'mission_done', 'missions_all', 'mistake_fixed',
                    'reminder_set', 'invite_created', 'invite_shared') then return; end if;
  if (select count(*) from events where user_id = me and created_at > now() - interval '1 day') >= 300 then return; end if;
  insert into events (user_id, name, props) values (me, p_name, coalesce(p_props, '{}'::jsonb) - 'user_id');
end $$;

-- ---------------------------------------------------------------- nivel inicial
-- Al empezar se elige "recién empiezo / sé jugar / juego en club": fija los ratings iniciales.
-- Solo se puede mientras no haya partidas ni problemas con rating.
create or replace function public.set_start_level(p_level text) returns profiles
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); p public.profiles; r int;
begin
  r := case p_level when 'new' then 600 when 'basic' then 1000 when 'club' then 1400 end;
  if r is null then raise exception 'Nivel inválido' using errcode = 'P0001'; end if;
  select * into p from profiles where id = me for update;
  if p.g_bala + p.g_blitz + p.g_rapidas + p.g_corr + p.bg_bala + p.bg_blitz + p.bg_rapidas + p.bg_corr + p.pz_g + p.g_960 > 0 then
    return p;   -- ya tiene partidas: no se toca
  end if;
  update profiles set r_bala = r, r_blitz = r, r_rapidas = r, r_corr = r, r_960 = r,
                      b_bala = r, b_blitz = r, b_rapidas = r, b_corr = r, pz_r = r, g2 = '{}'::jsonb
   where id = me returning * into p;
  insert into events (user_id, name, props) values (me, 'onboarding_level', jsonb_build_object('level', p_level));
  return p;
end $$;

-- ---------------------------------------------------------------- misiones del día
-- 1) resolver el problema del día, 2) terminar una partida, 3) corregir un error propio (Mis errores)
create or replace function public.my_day() returns json
language sql stable security definer set search_path = public as $$
  with me as (select auth.uid() id, (now() at time zone 'America/Santiago')::date d),
  daily as (select (daily_puzzle())->>'id' id)
  select json_build_object(
    'daily', exists (select 1 from puzzle_attempts a, me, daily where a.user_id = me.id and a.puzzle_id = daily.id),
    'game', exists (select 1 from games g, me where (g.owner = me.id or me.id in (g.white, g.black)) and g.status = 'finished'
                      and coalesce(g.reason, '') <> 'abort' and (g.ended_at at time zone 'America/Santiago')::date = me.d),
    'mistake', exists (select 1 from events e, me where e.user_id = me.id and e.name = 'mistake_fixed'
                         and (e.created_at at time zone 'America/Santiago')::date = me.d),
    'reminder_hour', (select reminder_hour from profiles, me where profiles.id = me.id))
  from me
$$;

-- ---------------------------------------------------------------- recordatorio de racha
alter table public.profiles add column if not exists reminder_hour smallint check (reminder_hour between 0 and 23);
create or replace function public.set_reminder(p_hour int) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me();
begin
  if p_hour is not null and (p_hour < 0 or p_hour > 23) then raise exception 'Hora inválida' using errcode = 'P0001'; end if;
  update profiles set reminder_hour = p_hour where id = me;
  insert into events (user_id, name, props) values (me, 'reminder_set', jsonb_build_object('hour', p_hour));
end $$;

-- racha: días seguidos (hora de Chile) con al menos un problema resuelto, contando desde hoy o ayer
create or replace function public._pz_streak(p_user uuid) returns int
language plpgsql stable security definer set search_path = public as $$
declare d date := (now() at time zone 'America/Santiago')::date; n int := 0; days date[];
begin
  select array_agg(distinct (created_at at time zone 'America/Santiago')::date) into days
    from puzzle_attempts where user_id = p_user and ok and created_at > now() - interval '400 days';
  if days is null then return 0; end if;
  if not (d = any(days)) then d := d - 1; end if;
  while d = any(days) loop n := n + 1; d := d - 1; end loop;
  return n;
end $$;

-- a quién recordar en esta hora: lo pidió para esta hora, tiene avisos activos y hoy no ha jugado ni resuelto
create or replace function public._reminders_due() returns json
language sql stable security definer set search_path = public as $$
  with h as (select extract(hour from now() at time zone 'America/Santiago')::int hr, (now() at time zone 'America/Santiago')::date d)
  select coalesce(json_agg(json_build_object('user', p.id, 'streak', _pz_streak(p.id))), '[]'::json)
    from profiles p, h
   where p.reminder_hour = h.hr
     and exists (select 1 from push_subs s where s.user_id = p.id)
     and not exists (select 1 from puzzle_attempts a where a.user_id = p.id and (a.created_at at time zone 'America/Santiago')::date = h.d)
     and not exists (select 1 from games g where (g.owner = p.id or p.id in (g.white, g.black))
                       and (g.created_at at time zone 'America/Santiago')::date = h.d)
$$;

-- ---------------------------------------------------------------- invitaciones con desafío
-- El invitador crea un desafío por enlace (correspondencia o 10 min) y comparte ?inv=CÓDIGO.
-- Quien lo abre ve quién lo invita; al entrar con su cuenta quedan como amigos y la partida empieza.
create table if not exists public.invites (
  code text primary key,
  inviter uuid not null references public.profiles(id) on delete cascade,
  tc text not null,
  created_at timestamptz not null default now()
);
create index if not exists invites_inviter on public.invites (inviter, created_at);
alter table public.invites enable row level security;
grant select, insert, update, delete on public.invites to service_role;

create table if not exists public.invite_accepts (
  code text not null references public.invites(code) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  game_id uuid,
  created_at timestamptz not null default now(),
  primary key (code, user_id)
);
create index if not exists invite_accepts_user on public.invite_accepts (user_id);
alter table public.invite_accepts enable row level security;
grant select, insert, update, delete on public.invite_accepts to service_role;

create or replace function public.create_invite(p_tc text) returns text
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); c public.challenges;
begin
  if p_tc not in ('corr-1', 'corr-3', '10+0', '5+3') then raise exception 'Ritmo inválido' using errcode = 'P0001'; end if;
  if (select count(*) from invites where inviter = me and created_at > now() - interval '1 day') >= 20 then
    raise exception 'Ya creaste 20 invitaciones hoy' using errcode = 'P0001';
  end if;
  c := create_challenge(null, p_tc, 'r');
  insert into invites (code, inviter, tc) values (c.code, me, p_tc);
  insert into events (user_id, name, props) values (me, 'invite_created', jsonb_build_object('tc', p_tc));
  return c.code;
end $$;

-- datos para la pantalla de bienvenida del invitado (sirve sin cuenta)
create or replace function public.invite_info(p_code text) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('inviter', p.username, 'tc', i.tc,
           'open', exists (select 1 from challenges c where c.code = i.code and c.status = 'open'))
    from invites i join profiles p on p.id = i.inviter
   where i.code = upper(p_code)
$$;

-- aceptar: quedan como amigos y, si el desafío sigue abierto, empieza la partida
create or replace function public.accept_invite(p_code text) returns json
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); i public.invites; gid uuid; lo uuid; hi uuid; is_new boolean;
begin
  select * into i from invites where code = upper(p_code);
  if not found then raise exception 'La invitación no existe' using errcode = 'P0001'; end if;
  if i.inviter = me then raise exception 'Es tu propia invitación: compártela con un amigo' using errcode = 'P0001'; end if;
  if _blocked(me, i.inviter) then raise exception 'No es posible aceptar esta invitación' using errcode = 'P0001'; end if;
  lo := least(me, i.inviter); hi := greatest(me, i.inviter);
  insert into friendships (a, b, requested_by, status) values (lo, hi, i.inviter, 'accepted')
    on conflict (a, b) do update set status = 'accepted';
  is_new := not exists (select 1 from invite_accepts where code = i.code and user_id = me);
  if exists (select 1 from challenges c where c.code = i.code and c.status = 'open') then
    gid := accept_challenge(null, i.code);
  end if;
  insert into invite_accepts (code, user_id, game_id) values (i.code, me, gid)
    on conflict (code, user_id) do update set game_id = coalesce(excluded.game_id, invite_accepts.game_id);
  return json_build_object('game', gid, 'inviter', (select username from profiles where id = i.inviter), 'new', is_new);
end $$;

-- ---------------------------------------------------------------- embudo (solo administradores)
create or replace function public.admin_funnel(p_days int default 30) returns json
language plpgsql stable security definer set search_path = public as $$
declare me uuid := _require_me();
begin
  if not coalesce((select is_admin from profiles where id = me), false) then raise exception 'Solo administradores' using errcode = 'P0001'; end if;
  return (
    with u as (
      select p.id, (p.created_at at time zone 'America/Santiago')::date d0 from profiles p
       where p.created_at > now() - make_interval(days => greatest(1, least(p_days, 365)))),
    m as (
      select u.id, u.d0,
        exists (select 1 from events e where e.user_id = u.id and e.name = 'onboarding_level') lvl,
        exists (select 1 from games g where (g.owner = u.id or u.id in (g.white, g.black)) and g.status = 'finished'
                  and (g.ended_at at time zone 'America/Santiago')::date = u.d0) game0,
        exists (select 1 from puzzle_attempts a where a.user_id = u.id and (a.created_at at time zone 'America/Santiago')::date = u.d0) pz0,
        exists (select 1 from user_days x where x.user_id = u.id and x.day = u.d0 + 1) d1,
        exists (select 1 from user_days x where x.user_id = u.id and x.day between u.d0 + 1 and u.d0 + 7) d7,
        exists (select 1 from invite_accepts ia where ia.user_id = u.id) invited
      from u)
    select json_build_object(
      'users', count(*),
      'level', count(*) filter (where lvl), 'game_day0', count(*) filter (where game0), 'puzzle_day0', count(*) filter (where pz0),
      'back_day1', count(*) filter (where d1), 'back_week1', count(*) filter (where d7), 'via_invite', count(*) filter (where invited),
      'invites_created', (select count(*) from invites where created_at > now() - make_interval(days => p_days)),
      'invites_accepted', (select count(*) from invite_accepts where created_at > now() - make_interval(days => p_days)),
      'reminders_on', (select count(*) from profiles where reminder_hour is not null),
      'by_day', (select coalesce(json_agg(x order by x.d0 desc), '[]'::json) from (
         select d0, count(*) n, count(*) filter (where game0) game0, count(*) filter (where d1) d1, count(*) filter (where d7) d7
           from m group by d0) x))
    from m);
end $$;

do $$ declare f text; begin
  foreach f in array array['public.touch_day()', 'public.track(text,jsonb)', 'public.set_start_level(text)', 'public.my_day()',
                           'public.set_reminder(integer)', 'public.create_invite(text)', 'public.accept_invite(text)', 'public.admin_funnel(integer)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
revoke all on function public.invite_info(text) from public;
grant execute on function public.invite_info(text) to anon, authenticated;
revoke all on function public._pz_streak(uuid) from public, anon, authenticated;
revoke all on function public._reminders_due() from public, anon, authenticated;

-- recordatorios: cada hora la base junta a quién recordar y llama a «notificar» con un secreto propio
create extension if not exists pg_net;
insert into public.app_secrets (k, v) values ('cron_secret', encode(extensions.gen_random_bytes(24), 'hex')) on conflict (k) do nothing;
create or replace function public._send_reminders() returns bigint
language plpgsql security definer set search_path = public as $$
declare lst json := _reminders_due();
begin
  if json_array_length(lst) = 0 then return null; end if;
  return net.http_post(
    url := 'https://lxblxsjipcfsuzufhcqd.supabase.co/functions/v1/notificar',
    body := jsonb_build_object('type', 'reminders', 'list', lst),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron', (select v from app_secrets where k = 'cron_secret')),
    timeout_milliseconds := 30000);
end $$;
revoke all on function public._send_reminders() from public, anon, authenticated;
select cron.unschedule(jobid) from cron.job where jobname = 'jaque-recordatorios';
select cron.schedule('jaque-recordatorios', '1 * * * *', 'select public._send_reminders()');

-- ================================================================ privacidad de columnas de perfiles (dic-2026)
-- Ningún usuario puede leer directamente de otro el rating contra el bot ni el de problemas (son privados).
-- Los correos están en auth.users, que la app no puede leer; ninguna función pública devuelve correos.
revoke select (bot_d, bot_games, bot_l, bot_w, pz_best_run, pz_g, pz_ok, pz_r) on public.profiles from authenticated, anon;
-- ================================================================ reportar usuarios y conversaciones (dic-2026)
-- Además de publicaciones y foros se puede reportar a un usuario (desde su perfil o desde los mensajes).
-- Si el reporte se hace desde una conversación, se guarda una copia de los últimos mensajes que esa
-- persona le envió a quien reporta, para que un administrador pueda revisarlos.
alter table public.content_reports drop constraint if exists content_reports_kind_check;
alter table public.content_reports add constraint content_reports_kind_check check (kind in ('post','comment','thread','reply','user'));
alter table public.content_reports add column if not exists context text;

create or replace function public.report_user(p_user uuid, p_reason text default null, p_with_messages boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); recent int; ctx text := null; lo uuid; hi uuid;
begin
  if me is null then raise exception 'No autenticado' using errcode='28000'; end if;
  if p_user is null or p_user = me or not exists (select 1 from profiles where id = p_user) then raise exception 'Usuario inválido' using errcode='P0001'; end if;
  select count(*) into recent from content_reports where reporter = me and created_at > now() - interval '1 hour';
  if recent >= 30 then raise exception 'Demasiados reportes. Espera un poco.' using errcode='P0001'; end if;
  if p_with_messages then
    lo := least(me, p_user); hi := greatest(me, p_user);
    select string_agg(to_char(created_at at time zone 'America/Santiago', 'DD-MM HH24:MI') || ' · ' || left(body, 300), E'\n' order by id)
      into ctx from (select id, created_at, body from dm_messages where a = lo and b = hi and sender = p_user order by id desc limit 10) x;
  end if;
  insert into content_reports(kind, target, reporter, reason, context)
  values ('user', p_user, me, left(coalesce(p_reason,''), 300), ctx)
  on conflict (kind, target, reporter) do update set reason = excluded.reason, context = coalesce(excluded.context, content_reports.context), created_at = now();
end $$;
revoke all on function public.report_user(uuid, text, boolean) from public, anon;
grant execute on function public.report_user(uuid, text, boolean) to authenticated;

drop function if exists public.list_reports(int);
create function public.list_reports(p_limit int default 50)
returns table(kind text, target uuid, reports bigint, body text, username text, last_at timestamptz, reasons text)
language sql stable security definer set search_path = public as $$
  select r.kind, r.target, count(*) as reports,
    case r.kind
      when 'post' then (select body from public.posts where id=r.target)
      when 'comment' then (select body from public.post_comments where id=r.target)
      when 'thread' then (select title || ' — ' || left(body,120) from public.forum_threads where id=r.target)
      when 'reply' then (select body from public.forum_replies where id=r.target)
      else string_agg(r.context, E'\n—\n') end as body,
    case r.kind
      when 'post' then (select pr.username from public.posts p join public.profiles pr on pr.id=p.author where p.id=r.target)
      when 'comment' then (select pr.username from public.post_comments c join public.profiles pr on pr.id=c.author where c.id=r.target)
      when 'thread' then (select pr.username from public.forum_threads t join public.profiles pr on pr.id=t.author where t.id=r.target)
      when 'reply' then (select pr.username from public.forum_replies x join public.profiles pr on pr.id=x.author where x.id=r.target)
      else (select username from public.profiles where id=r.target) end as username,
    max(r.created_at) as last_at,
    string_agg(nullif(r.reason,''), ' | ') as reasons
  from public.content_reports r where public.is_admin()
  group by r.kind, r.target order by max(r.created_at) desc limit least(coalesce(p_limit,50),100);
$$;
revoke all on function public.list_reports(int) from public, anon;
grant execute on function public.list_reports(int) to authenticated;

-- ================================================================ canal de ayuda y sugerencias (dic-2026)
-- Cualquiera (con o sin cuenta) puede escribir; solo los administradores lo leen. El contacto es opcional.
create table if not exists public.feedback (
  id bigint generated always as identity primary key,
  user_id uuid references public.profiles(id) on delete set null,
  kind text not null check (kind in ('problem','idea','account','other')),
  body text not null check (length(body) between 3 and 2000),
  contact text check (contact is null or length(contact) <= 120),
  page text check (page is null or length(page) <= 200),
  done boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists feedback_created on public.feedback (created_at desc);
create index if not exists feedback_user on public.feedback (user_id);
alter table public.feedback enable row level security;
revoke all on public.feedback from anon, authenticated;

create or replace function public.send_feedback(p_kind text, p_body text, p_contact text default null, p_page text default null)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); n int;
begin
  if p_kind not in ('problem','idea','account','other') then raise exception 'Tipo inválido' using errcode='P0001'; end if;
  if length(trim(coalesce(p_body,''))) < 3 then raise exception 'Escribe un poco más' using errcode='P0001'; end if;
  if me is not null then
    select count(*) into n from feedback where user_id = me and created_at > now() - interval '1 day';
    if n >= 10 then raise exception 'Ya enviaste varios mensajes hoy. Gracias, los revisaremos.' using errcode='P0001'; end if;
  else
    select count(*) into n from feedback where user_id is null and created_at > now() - interval '1 day';
    if n >= 100 then raise exception 'No pudimos recibir tu mensaje ahora. Intenta mañana.' using errcode='P0001'; end if;
  end if;
  insert into feedback (user_id, kind, body, contact, page)
  values (me, p_kind, left(trim(p_body), 2000), nullif(left(trim(coalesce(p_contact,'')), 120), ''), left(p_page, 200));
end $$;
revoke all on function public.send_feedback(text, text, text, text) from public;
grant execute on function public.send_feedback(text, text, text, text) to anon, authenticated;

create or replace function public.list_feedback(p_limit int default 50)
returns table(id bigint, kind text, body text, contact text, page text, username text, created_at timestamptz, done boolean)
language sql stable security definer set search_path = public as $$
  select f.id, f.kind, f.body, f.contact, f.page, p.username, f.created_at, f.done
    from feedback f left join profiles p on p.id = f.user_id
   where public.is_admin() order by f.done, f.created_at desc limit least(coalesce(p_limit,50),200);
$$;
create or replace function public.feedback_done(p_id bigint, p_done boolean default true)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'No autorizado' using errcode='42501'; end if;
  update feedback set done = p_done where id = p_id;
end $$;
revoke all on function public.list_feedback(int) from public, anon;
grant execute on function public.list_feedback(int) to authenticated;
revoke all on function public.feedback_done(bigint, boolean) from public, anon;
grant execute on function public.feedback_done(bigint, boolean) to authenticated;

-- al borrar una cuenta se borran también los reportes contra ella (con la copia de sus mensajes)
create or replace function public._reports_cleanup() returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from content_reports where kind = 'user' and target = old.id;
  return old;
end $$;
revoke all on function public._reports_cleanup() from public, anon, authenticated;
drop trigger if exists reports_cleanup on public.profiles;
create trigger reports_cleanup after delete on public.profiles for each row execute function public._reports_cleanup();
-- ================================================================ visitas anónimas y retención (dic-2026)
-- Cada navegador genera un identificador al azar (no es la cuenta ni la IP) y avisa una vez al día que abrió
-- la app. Solo se guarda el día, ese identificador, si es su primera visita, desde qué sitio llegó (solo el
-- dominio), si es teléfono o computador y si abrió la app instalada. Sirve para contar visitas y retención.
create table if not exists public.visits (
  day date not null,
  vid uuid not null,
  first boolean not null default false,
  ref text check (ref is null or length(ref) <= 80),
  mobile boolean,
  pwa boolean,
  logged boolean not null default false,
  primary key (day, vid)
);
create index if not exists visits_vid on public.visits (vid);
alter table public.visits enable row level security;
revoke all on public.visits from anon, authenticated;

create or replace function public.log_visit(p_vid uuid, p_first boolean default false, p_ref text default null, p_mobile boolean default null, p_pwa boolean default null)
returns void language plpgsql security definer set search_path = public as $$
declare d date := (now() at time zone 'America/Santiago')::date;
begin
  if p_vid is null then return; end if;
  -- tope de seguridad: no más de 20.000 filas por día
  if (select count(*) from visits where day = d) >= 20000 then return; end if;
  insert into visits (day, vid, first, ref, mobile, pwa, logged)
  values (d, p_vid, coalesce(p_first, false), nullif(left(lower(regexp_replace(coalesce(p_ref, ''), '^www\.', '')), 80), ''), p_mobile, p_pwa, auth.uid() is not null)
  on conflict (day, vid) do update set logged = visits.logged or excluded.logged;
end $$;
revoke all on function public.log_visit(uuid, boolean, text, boolean, boolean) from public;
grant execute on function public.log_visit(uuid, boolean, text, boolean, boolean) to anon, authenticated;

-- visitas y retención para administradores
create or replace function public.admin_visits(p_days int default 30) returns json
language plpgsql stable security definer set search_path = public as $$
declare me uuid := _require_me(); n int := greatest(1, least(coalesce(p_days, 30), 365)); today date := (now() at time zone 'America/Santiago')::date;
begin
  if not coalesce((select is_admin from profiles where id = me), false) then raise exception 'Solo administradores' using errcode = 'P0001'; end if;
  return json_build_object(
    'visitors', (select count(distinct vid) from visits where day > today - n),
    'new_visitors', (select count(*) from visits where day > today - n and first),
    'today', (select count(*) from visits where day = today),
    'mobile_pct', (select round(100.0 * count(*) filter (where mobile) / nullif(count(*), 0)) from visits where day > today - n),
    'pwa_pct', (select round(100.0 * count(*) filter (where pwa) / nullif(count(*), 0)) from visits where day > today - n),
    'by_day', (select coalesce(json_agg(x order by x.day desc), '[]'::json) from (
        select day, count(*) n, count(*) filter (where first) nw, count(*) filter (where logged) lg from visits where day > today - least(n, 14) group by day) x),
    'refs', (select coalesce(json_agg(x order by x.n desc), '[]'::json) from (
        select ref, count(*) n from visits where day > today - n and first and ref is not null group by ref order by count(*) desc limit 8) x),
    -- retención de visitantes nuevos: volvieron entre el día 1 y 7, y entre el 8 y 30
    'v_ret7', (select json_build_object('base', count(*), 'back', count(*) filter (where exists (select 1 from visits w where w.vid = v.vid and w.day between v.day + 1 and v.day + 7)))
                from visits v where v.first and v.day between today - n and today - 7),
    'v_ret30', (select json_build_object('base', count(*), 'back', count(*) filter (where exists (select 1 from visits w where w.vid = v.vid and w.day between v.day + 8 and v.day + 30)))
                from visits v where v.first and v.day between today - greatest(n, 60) and today - 30),
    -- retención de cuentas: días activos con cuenta (desde el 11-12-2026)
    'u_ret7', (select json_build_object('base', count(*), 'back', count(*) filter (where exists (select 1 from user_days x where x.user_id = p.id and x.day between (p.created_at at time zone 'America/Santiago')::date + 1 and (p.created_at at time zone 'America/Santiago')::date + 7)))
                from profiles p where (p.created_at at time zone 'America/Santiago')::date between greatest(today - 90, date '2026-12-11') and today - 7),
    'u_ret30', (select json_build_object('base', count(*), 'back', count(*) filter (where exists (select 1 from user_days x where x.user_id = p.id and x.day between (p.created_at at time zone 'America/Santiago')::date + 8 and (p.created_at at time zone 'America/Santiago')::date + 30)))
                from profiles p where (p.created_at at time zone 'America/Santiago')::date between greatest(today - 120, date '2026-12-11') and today - 30),
    'active7', (select count(distinct user_id) from user_days where day > today - 7),
    'active30', (select count(distinct user_id) from user_days where day > today - 30)
  );
end $$;
revoke all on function public.admin_visits(int) from public, anon;
grant execute on function public.admin_visits(int) to authenticated;

-- limpieza: visitas de más de 400 días
create or replace function public._visits_cleanup() returns void language sql security definer set search_path = public as $$
  delete from visits where day < (now() at time zone 'America/Santiago')::date - 400;
$$;
revoke all on function public._visits_cleanup() from public, anon, authenticated;
do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'jaque-visitas-limpieza';
  perform cron.schedule('jaque-visitas-limpieza', '41 7 * * 1', 'select public._visits_cleanup()');
end $$;

-- ================================================================ estudios propios (dic-2026)
-- Un estudio son capítulos con árbol de jugadas, comentarios y flechas (jsonb). Privado salvo que el dueño
-- lo marque público: entonces cualquiera con el link lo puede ver (sin poder editarlo).
create table if not exists public.studies (
  id uuid primary key,
  owner uuid not null references public.profiles(id) on delete cascade,
  title text not null,
  data jsonb not null,
  is_public boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists studies_owner on public.studies (owner, updated_at desc);
alter table public.studies enable row level security;
grant select, insert, update, delete on public.studies to service_role;

create or replace function public.my_studies() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'title', title, 'data', data, 'is_public', is_public, 'updated_at', updated_at) order by updated_at desc), '[]'::jsonb)
    from studies where owner = auth.uid()
$$;

create or replace function public.save_study(p_id uuid, p_title text, p_data jsonb, p_public boolean) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); t text := left(btrim(coalesce(p_title, '')), 80); own uuid; ts timestamptz := now();
begin
  if p_id is null or t = '' then raise exception 'Datos inválidos' using errcode = 'P0001'; end if;
  if jsonb_typeof(p_data -> 'chapters') <> 'array' or jsonb_array_length(p_data -> 'chapters') not between 1 and 64 then
    raise exception 'Un estudio debe tener entre 1 y 64 capítulos' using errcode = 'P0001';
  end if;
  if octet_length(p_data::text) > 300000 then raise exception 'El estudio es demasiado grande' using errcode = 'P0001'; end if;
  select owner into own from studies where id = p_id;
  if found and own <> me then raise exception 'Estudio no encontrado' using errcode = 'P0001'; end if;
  if not found and (select count(*) from studies where owner = me) >= 100 then
    raise exception 'Llegaste al máximo de 100 estudios' using errcode = 'P0001';
  end if;
  insert into studies (id, owner, title, data, is_public, updated_at) values (p_id, me, t, p_data, coalesce(p_public, false), ts)
  on conflict (id) do update set title = excluded.title, data = excluded.data, is_public = excluded.is_public, updated_at = ts
   where studies.owner = me;
  return ts;
end $$;

create or replace function public.delete_study(p_id uuid) returns void
language sql security definer set search_path = public as $$
  delete from studies where id = p_id and owner = auth.uid()
$$;

-- ver un estudio: el dueño siempre; los demás (con o sin cuenta) solo si es público
create or replace function public.get_study(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', s.id, 'title', s.title, 'data', s.data, 'is_public', s.is_public, 'updated_at', s.updated_at,
                            'author', p.username, 'mine', s.owner = auth.uid())
    from studies s join profiles p on p.id = s.owner
   where s.id = p_id and (s.is_public or s.owner = auth.uid())
$$;

do $$ declare f text; begin
  foreach f in array array['public.my_studies()', 'public.save_study(uuid, text, jsonb, boolean)', 'public.delete_study(uuid)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
revoke all on function public.get_study(uuid) from public;
grant execute on function public.get_study(uuid) to anon, authenticated;
-- ================================================================ importadas: hasta 5000 por usuario y sincronización incremental (dic-2026)
create or replace function public.ext_save(p_games jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare me uuid := _require_me(); n int;
begin
  if jsonb_typeof(p_games) <> 'array' or jsonb_array_length(p_games) > 200 then raise exception 'Datos inválidos' using errcode = 'P0001'; end if;
  insert into ext_games (user_id, id, src, played_at, data)
  select me, left(e->>'id', 80), left(coalesce(e->>'src', '?'), 20), to_timestamp(coalesce((e->>'date')::bigint, 0) / 1000.0), e
    from jsonb_array_elements(p_games) e
   where e->>'id' ~ '^(cc|li):' and length(e::text) <= 60000 and jsonb_typeof(e->'sans') = 'array'
  on conflict (user_id, id) do update set data = excluded.data, updated_at = now();
  get diagnostics n = row_count;
  delete from ext_games where user_id = me and id in (
    select id from ext_games where user_id = me order by played_at desc offset 5000);
  return n;
end $$;

create or replace function public.ext_list() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(data order by played_at desc), '[]'::jsonb)
    from (select data, played_at from ext_games where user_id = auth.uid() order by played_at desc limit 5000) x
$$;

-- solo lo que cambió desde la última vez (más la lista de ids, para subir lo que falte en la nube)
create or replace function public.ext_sync(p_since timestamptz) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'now', now(),
    'ids', (select coalesce(jsonb_agg(id), '[]'::jsonb) from ext_games where user_id = auth.uid()),
    'rows', (select coalesce(jsonb_agg(data order by played_at desc), '[]'::jsonb) from ext_games
              where user_id = auth.uid() and (p_since is null or updated_at > p_since - interval '1 minute')))
$$;
revoke all on function public.ext_sync(timestamptz) from public, anon;
grant execute on function public.ext_sync(timestamptz) to authenticated;

-- ================================================================ alerta de espacio de la base (dic-2026)
-- Cada día revisa el tamaño de la base y, al cruzar 300, 400 o 450 MB (plan Free = 500 MB), crea un aviso en
-- Sentry (proyecto jaque); la regla «error nuevo o que vuelve» lo manda por correo. Prueba: select _db_size_alert(true).
insert into public.app_secrets (k, v) values ('sentry_key', '1a509ee514f066479957f6ab3ba6b4fb') on conflict (k) do update set v = excluded.v;
insert into public.app_secrets (k, v) values ('db_alert_level', '0') on conflict (k) do nothing;
create or replace function public._db_size_alert(p_test boolean default false) returns text
language plpgsql security definer set search_path = public as $$
declare
  mb numeric := round(pg_database_size(current_database()) / 1048576.0, 1);
  done int := coalesce((select v::int from app_secrets where k = 'db_alert_level'), 0);
  lvl int := case when p_test then -1 when mb >= 450 then 450 when mb >= 400 then 400 when mb >= 300 then 300 else 0 end;
  ext numeric := round(pg_total_relation_size('public.ext_games') / 1048576.0, 1);
  msg text;
begin
  if lvl = 0 or (lvl > 0 and lvl <= done) then return 'ok ' || mb || ' MB'; end if;
  msg := case when p_test then 'Prueba de alerta: la base de AndesChess usa ' || mb || ' MB de 500 MB'
              else 'La base de AndesChess pasó los ' || lvl || ' MB: usa ' || mb || ' MB de 500 MB (plan Free)' end;
  perform net.http_post(
    url := 'https://o4512573164814336.ingest.us.sentry.io/api/4512573171433473/store/',
    body := jsonb_build_object(
      'message', msg, 'level', 'warning', 'platform', 'other', 'logger', 'db-size',
      'fingerprint', jsonb_build_array('db-size', case when p_test then 'prueba' else lvl::text end),
      'tags', jsonb_build_object('alerta', 'espacio-base', 'umbral_mb', lvl),
      'extra', jsonb_build_object('base_mb', mb, 'partidas_importadas_mb', ext, 'limite_free_mb', 500,
        'que_hacer', 'Pasar a Supabase Pro (8 GB) o compactar el análisis de las partidas importadas')),
    headers := jsonb_build_object('Content-Type', 'application/json',
      'X-Sentry-Auth', 'Sentry sentry_version=7, sentry_client=andeschess-db/1.0, sentry_key=' || (select v from app_secrets where k = 'sentry_key')),
    timeout_milliseconds := 15000);
  if not p_test then update app_secrets set v = lvl::text where k = 'db_alert_level'; end if;
  return 'aviso ' || msg;
end $$;
revoke all on function public._db_size_alert(boolean) from public, anon, authenticated;
select cron.unschedule(jobid) from cron.job where jobname = 'andeschess-espacio-base';
select cron.schedule('andeschess-espacio-base', '17 12 * * *', 'select public._db_size_alert()');
