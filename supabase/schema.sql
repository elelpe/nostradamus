-- Nostradamus – Datenbank (Supabase / PostgreSQL)
-- Einmal im SQL-Editor von Supabase ausführen. Kann gefahrlos erneut ausgeführt werden.
--
-- Grundsatz: Die Spielseite darf keine Tabelle direkt lesen oder schreiben. Sie ruft nur die
-- Funktionen am Ende dieser Datei auf; jede prüft den persönlichen Code des Spielers und die Regeln
-- (Mitgliedschaft, Tippfenster, Sichtbarkeit fremder Tipps). Der KI-Lauf schreibt Runden und
-- Ereignisse mit dem geheimen Dienstschlüssel, der nur bei GitHub hinterlegt ist.

create table if not exists players (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 24),
  secret_hash text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 30),
  lang text not null check (lang in ('de', 'en')),
  subs text[] not null,
  counts jsonb not null,
  bots boolean not null default false,
  invite text not null unique,
  leader uuid not null references players (id),
  created_at timestamptz not null default now()
);

create table if not exists members (
  group_id uuid not null references groups (id) on delete cascade,
  player_id uuid not null references players (id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (group_id, player_id)
);
create index if not exists members_player on members (player_id);
create index if not exists players_created on players (created_at);
create index if not exists groups_created on groups (created_at);

-- Kalenderrunden (vom KI-Lauf angelegt). tip_close: bis dahin darf getippt werden.
create table if not exists rounds (
  id text primary key,
  mode text not null check (mode in ('week', 'month', 'year')),
  starts date not null,
  ends date not null,
  tip_close timestamptz not null
);

-- Zentraler Pool. key ist für die deutsche und die englische Fassung desselben Ereignisses gleich.
create table if not exists events (
  id text primary key,
  key text not null,
  round_id text not null references rounds (id) on delete cascade,
  lang text not null check (lang in ('de', 'en')),
  sub text not null,
  statement text not null,
  deadline date not null,
  prob int not null check (prob between 5 and 95),
  rationale text not null default '',
  criterion text not null default '',
  source_title text not null default '',
  source_url text not null default '',
  outcome text check (outcome in ('yes', 'no', 'void')),
  outcome_title text not null default '',
  outcome_url text not null default '',
  outcome_why text not null default '',
  tries int not null default 0,
  last_try date,
  created_at timestamptz not null default now()
);
create index if not exists events_round on events (round_id, lang, sub);
create index if not exists events_open on events (deadline) where outcome is null;

-- Welche Ereignisse eine Gruppe in einer Runde gezogen hat
create table if not exists draws (
  group_id uuid not null references groups (id) on delete cascade,
  round_id text not null references rounds (id) on delete cascade,
  event_ids text[] not null,
  drawn_at timestamptz not null default now(),
  primary key (group_id, round_id)
);

create table if not exists tips (
  group_id uuid not null references groups (id) on delete cascade,
  player_id uuid not null references players (id) on delete cascade,
  event_id text not null references events (id) on delete cascade,
  round_id text not null,
  side text not null check (side in ('yes', 'no')),
  updated_at timestamptz not null default now(),
  primary key (group_id, player_id, event_id)
);
create index if not exists tips_round on tips (group_id, round_id);

-- Kein direkter Zugriff für die Spielseite
alter table players enable row level security;
alter table groups enable row level security;
alter table members enable row level security;
alter table rounds enable row level security;
alter table events enable row level security;
alter table draws enable row level security;
alter table tips enable row level security;
revoke all on players, groups, members, rounds, events, draws, tips from anon, authenticated;
grant usage on schema public to anon, authenticated, service_role;
grant all on players, groups, members, rounds, events, draws, tips to service_role;

-- An welchen Tagen der KI-Lauf für eine Unterkategorie einer Runde Ereignisse zu erzeugen versucht hat.
-- Begrenzt das Nachfüllen dünner Themen (spart Suchen und Tokens).
create table if not exists gen_tries (
  round_id text not null references rounds (id) on delete cascade,
  sub text not null,
  day date not null,
  primary key (round_id, sub, day)
);
alter table gen_tries enable row level security;
revoke all on gen_tries from anon, authenticated;
grant all on gen_tries to service_role;

-- ---- interne Helfer (von außen nicht aufrufbar) -------------------------------------------------
create schema if not exists nd;
revoke all on schema nd from public;

create or replace function nd.hash(p_code text) returns text
language sql immutable as $$ select encode(sha256(convert_to(p_code, 'UTF8')), 'hex') $$;

create or replace function nd.auth(p_code text) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare v uuid;
begin
  select id into v from players where secret_hash = nd.hash(coalesce(p_code, ''));
  if v is null then raise exception 'ND_AUTH'; end if;
  return v;
end $$;

create or replace function nd.member(p_player uuid, p_group uuid) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from members where group_id = p_group and player_id = p_player) then
    raise exception 'ND_NOT_MEMBER';
  end if;
end $$;

create or replace function nd.all_subs() returns text[] language sql immutable as $$
  select array['pol-de','pol-eu','pol-welt','pol-boerse','pol-konjunktur',
               'sp-fussball','sp-tennis','sp-motor','sp-us','sp-sonst',
               'te-ki','te-geraete','te-raumfahrt','te-forschung','te-energie',
               'ku-film','ku-musik','ku-preise','ku-games','ku-promis']
$$;

create or replace function nd.max_events(p_mode text) returns int language sql immutable as $$
  select case p_mode when 'year' then 40 else 20 end
$$;

-- Einstellungen einer Gruppe prüfen und in gültige Form bringen
create or replace function nd.clean_counts(p_counts jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'week', least(20, greatest(1, coalesce((p_counts->>'week')::int, 10))),
    'month', least(20, greatest(1, coalesce((p_counts->>'month')::int, 10))),
    'year', least(40, greatest(1, coalesce((p_counts->>'year')::int, 20))))
$$;

create or replace function nd.clean_subs(p_subs text[]) returns text[]
language plpgsql immutable as $$
declare v text[];
begin
  select array_agg(distinct s) into v from unnest(coalesce(p_subs, '{}')) s where s = any (nd.all_subs());
  if v is null then raise exception 'ND_NEED_TOPIC'; end if;
  return v;
end $$;

-- Bytes 6 und 8 einer UUID sind teilweise fest und bleiben deshalb außen vor
create or replace function nd.invite() returns text language sql volatile as $$
  select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + (get_byte(b, i) % 32), 1), '')
  from (select uuid_send(gen_random_uuid()) b) x, unnest(array[0, 1, 2, 3, 4, 5, 10, 11]) i
$$;

-- Bremse gegen Massen-Anmeldungen: Die Spielseite ist öffentlich, also könnte ein Skript beliebig viele Konten
-- oder Gruppen anlegen und die kostenlose Datenbank füllen. Deshalb gilt je Stunde und je Tag eine Obergrenze
-- für alle zusammen. Ist sie erreicht, heißt es für kurze Zeit: später noch einmal versuchen.
create or replace function nd.throttle(p_hour bigint, p_day bigint, p_max_hour int, p_max_day int) returns void
language plpgsql as $$
begin
  if p_hour >= p_max_hour or p_day >= p_max_day then raise exception 'ND_BUSY'; end if;
end $$;

-- Zieht für eine Gruppe die Ereignisse aller Runden, auf die noch getippt werden kann:
-- zufällig aus dem Pool, reihum über die gewählten Unterkategorien. Solange das Tippfenster offen ist,
-- wird eine zu kleine Ziehung ergänzt, sobald der Pool gewachsen ist. Gezogenes bleibt gezogen.
-- Die Gruppe wird dabei gesperrt, damit zwei gleichzeitige Aufrufe nicht doppelt ziehen. Eine begonnene Runde
-- bleibt in ihrer Sprache, und kein Ereignis kommt in zwei Sprachfassungen in dieselbe Ziehung.
create or replace function nd.draw(p_group uuid) returns void
language plpgsql security definer set search_path = public as $$
declare g groups; r rounds; v_have text[]; v_ids text[]; v_max int; v_lang text;
begin
  select * into g from groups where id = p_group for update;
  for r in select ro.* from rounds ro where ro.tip_close > now()
  loop
    select d.event_ids into v_have from draws d where d.group_id = p_group and d.round_id = r.id;
    v_have := coalesce(v_have, '{}');
    v_max := least(nd.max_events(r.mode), (g.counts->>r.mode)::int);
    continue when cardinality(v_have) >= v_max;
    v_lang := coalesce((select h.lang from events h where h.id = any (v_have) limit 1), g.lang);
    select array_agg(id) into v_ids from (
      select id from (
        select e.id, random() tie,
          row_number() over (partition by e.sub order by random())
            + (select count(*) from events h where h.id = any (v_have) and h.sub = e.sub) rn
        from events e
        where e.round_id = r.id and e.lang = v_lang and e.sub = any (g.subs)
          and e.key not in (select h.key from events h where h.id = any (v_have))
      ) x
      order by rn, tie
      limit v_max - cardinality(v_have)
    ) y;
    if v_ids is not null then
      insert into draws (group_id, round_id, event_ids) values (p_group, r.id, v_ids)
      on conflict (group_id, round_id) do update set event_ids = draws.event_ids || excluded.event_ids;
    end if;
  end loop;
end $$;

create or replace function nd.group_json(g groups) returns jsonb language sql stable as $$
  select jsonb_build_object('id', g.id, 'name', g.name, 'lang', g.lang, 'subs', to_jsonb(g.subs),
    'counts', g.counts, 'bots', g.bots, 'invite', g.invite, 'leader', g.leader)
$$;

-- ---- Funktionen für die Spielseite ---------------------------------------------------------------

-- Neues Konto. Der Code entsteht im Browser des Spielers; gespeichert wird nur sein Fingerabdruck.
create or replace function nd_register(p_name text, p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v uuid; v_name text := btrim(coalesce(p_name, ''));
begin
  if char_length(v_name) not between 1 and 24 then raise exception 'ND_BAD_NAME'; end if;
  if coalesce(p_code, '') !~ '^[A-Z2-9]{16}$' then raise exception 'ND_BAD_CODE'; end if;
  perform nd.throttle(
    (select count(*) from players where created_at > now() - interval '1 hour'),
    (select count(*) from players where created_at > now() - interval '1 day'), 60, 300);
  -- Konten, die seit 90 Tagen in keiner Gruppe sind, verschwinden wieder
  delete from players p where p.created_at < now() - interval '90 days'
    and not exists (select 1 from members m where m.player_id = p.id)
    and not exists (select 1 from groups g where g.leader = p.id);
  insert into players (name, secret_hash) values (v_name, nd.hash(p_code)) returning id into v;
  return jsonb_build_object('id', v, 'name', v_name);
end $$;

-- Wer bin ich, und in welchen Gruppen spiele ich? Dient auch der Anmeldung auf einem neuen Gerät.
create or replace function nd_me(p_code text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v uuid := nd.auth(p_code);
begin
  return (
    select jsonb_build_object('id', p.id, 'name', p.name, 'groups', coalesce((
      select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'lang', g.lang, 'leader', g.leader = p.id) order by m.joined_at)
      from members m join groups g on g.id = m.group_id where m.player_id = p.id), '[]'::jsonb))
    from players p where p.id = v);
end $$;

create or replace function nd_create_group(p_code text, p_name text, p_lang text, p_subs text[], p_counts jsonb, p_bots boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v uuid := nd.auth(p_code); g groups; v_name text := btrim(coalesce(p_name, ''));
begin
  if char_length(v_name) not between 1 and 30 then raise exception 'ND_BAD_NAME'; end if;
  if p_lang not in ('de', 'en') then raise exception 'ND_BAD_LANG'; end if;
  if (select count(*) from groups where leader = v) >= 20 then raise exception 'ND_TOO_MANY'; end if;
  perform nd.throttle(
    (select count(*) from groups where created_at > now() - interval '1 hour'),
    (select count(*) from groups where created_at > now() - interval '1 day'), 30, 150);
  insert into groups (name, lang, subs, counts, bots, invite, leader)
  values (v_name, p_lang, nd.clean_subs(p_subs), nd.clean_counts(p_counts), coalesce(p_bots, false), nd.invite(), v)
  returning * into g;
  insert into members (group_id, player_id) values (g.id, v);
  return nd.group_json(g);
end $$;

-- Nur der Gruppenleiter. Gilt für Runden, die noch nicht gezogen wurden.
create or replace function nd_update_group(p_code text, p_group uuid, p_name text, p_lang text, p_subs text[], p_counts jsonb, p_bots boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v uuid := nd.auth(p_code); g groups; v_name text := btrim(coalesce(p_name, ''));
begin
  select * into g from groups where id = p_group;
  if g.id is null or g.leader <> v then raise exception 'ND_NOT_LEADER'; end if;
  if char_length(v_name) not between 1 and 30 then raise exception 'ND_BAD_NAME'; end if;
  if p_lang not in ('de', 'en') then raise exception 'ND_BAD_LANG'; end if;
  update groups set name = v_name, lang = p_lang, subs = nd.clean_subs(p_subs),
    counts = nd.clean_counts(p_counts), bots = coalesce(p_bots, false)
  where id = p_group returning * into g;
  return nd.group_json(g);
end $$;

create or replace function nd_join_group(p_code text, p_invite text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v uuid := nd.auth(p_code); g groups;
begin
  select * into g from groups where invite = upper(regexp_replace(coalesce(p_invite, ''), '[^A-Za-z0-9]', '', 'g'));
  if g.id is null then raise exception 'ND_BAD_INVITE'; end if;
  if (select count(*) from members where group_id = g.id) >= 200 then raise exception 'ND_GROUP_FULL'; end if;
  insert into members (group_id, player_id) values (g.id, v) on conflict do nothing;
  return nd.group_json(g);
end $$;

-- Nur der Gruppenleiter: neuer Einladungscode. Der alte Link und der alte Code gelten danach nicht mehr.
create or replace function nd_new_invite(p_code text, p_group uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v uuid := nd.auth(p_code); g groups;
begin
  select * into g from groups where id = p_group;
  if g.id is null or g.leader <> v then raise exception 'ND_NOT_LEADER'; end if;
  update groups set invite = nd.invite() where id = p_group returning * into g;
  return nd.group_json(g);
end $$;

-- Nur der Gruppenleiter: ein Mitglied entfernen. Dessen Tipps in der Gruppe werden gelöscht, und der
-- Einladungscode wird erneuert, damit die Person nicht mit dem alten Link zurückkommt.
create or replace function nd_remove_member(p_code text, p_group uuid, p_player uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v uuid := nd.auth(p_code); g groups;
begin
  select * into g from groups where id = p_group;
  if g.id is null or g.leader <> v then raise exception 'ND_NOT_LEADER'; end if;
  if p_player = v or not exists (select 1 from members where group_id = p_group and player_id = p_player) then
    raise exception 'ND_BAD_TARGET';
  end if;
  delete from tips where group_id = p_group and player_id = p_player;
  delete from members where group_id = p_group and player_id = p_player;
  update groups set invite = nd.invite() where id = p_group returning * into g;
  return nd.group_json(g);
end $$;

-- Gruppe verlassen. Geht der Leiter, übernimmt das dienstälteste Mitglied; die letzte Person löst die Gruppe auf.
create or replace function nd_leave_group(p_code text, p_group uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v uuid := nd.auth(p_code); v_next uuid;
begin
  perform nd.member(v, p_group);
  select player_id into v_next from members where group_id = p_group and player_id <> v order by joined_at limit 1;
  if v_next is null then
    delete from groups where id = p_group;
  else
    update groups set leader = v_next where id = p_group and leader = v;
    delete from tips where group_id = p_group and player_id = v;
    delete from members where group_id = p_group and player_id = v;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- Tipp setzen, ändern (p_side 'yes' / 'no') oder zurücknehmen (p_side leer) – nur solange das Tippfenster offen ist.
create or replace function nd_set_tip(p_code text, p_group uuid, p_event text, p_side text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v uuid := nd.auth(p_code); v_round text; v_close timestamptz;
begin
  perform nd.member(v, p_group);
  select d.round_id, r.tip_close into v_round, v_close
  from draws d join rounds r on r.id = d.round_id
  where d.group_id = p_group and p_event = any (d.event_ids);
  if v_round is null then raise exception 'ND_NO_EVENT'; end if;
  if now() >= v_close then raise exception 'ND_CLOSED'; end if;
  if p_side in ('yes', 'no') then
    insert into tips (group_id, player_id, event_id, round_id, side) values (p_group, v, p_event, v_round, p_side)
    on conflict (group_id, player_id, event_id) do update set side = excluded.side, updated_at = now();
  else
    delete from tips where group_id = p_group and player_id = v and event_id = p_event;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- Alles, was die Spielseite für eine Gruppe braucht.
-- rounds: Runden mit allen Einzelheiten (offene und solche, die vor höchstens 40 Tagen endeten, oder p_round).
-- scores: Punkte jedes Spielers in jeder Runde der Gruppe (für Jahreswertung und Rundensieger).
-- Fremde Tipps sind erst nach Ende des Tippfensters enthalten.
create or replace function nd_group_state(p_code text, p_group uuid, p_round text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v uuid := nd.auth(p_code); g groups; v_rounds jsonb; v_scores jsonb; v_members jsonb;
begin
  perform nd.member(v, p_group);
  perform nd.draw(p_group);
  select * into g from groups where id = p_group;

  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'leader', p.id = g.leader) order by m.joined_at), '[]'::jsonb)
  into v_members from members m join players p on p.id = m.player_id where m.group_id = p_group;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id, 'mode', r.mode, 'open', r.tip_close > now(), 'tipClose', r.tip_close,
    'events', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', e.id, 'sub', e.sub, 'statement', e.statement, 'deadline', e.deadline, 'prob', e.prob,
        'rationale', e.rationale, 'criterion', e.criterion, 'sourceTitle', e.source_title, 'sourceUrl', e.source_url)
        order by e.deadline, e.id), '[]'::jsonb)
      from events e where e.id = any (d.event_ids)),
    'outcomes', (
      select coalesce(jsonb_object_agg(e.id, jsonb_build_object('o', e.outcome, 'title', e.outcome_title, 'url', e.outcome_url, 'why', e.outcome_why)), '{}'::jsonb)
      from events e where e.id = any (d.event_ids) and e.outcome is not null),
    'tips', (
      select coalesce(jsonb_object_agg(x.player_id, x.t), '{}'::jsonb) from (
        select t.player_id, jsonb_object_agg(t.event_id, t.side) t
        from tips t
        where t.group_id = p_group and t.round_id = r.id and t.event_id = any (d.event_ids)
          and (t.player_id = v or r.tip_close <= now())
        group by t.player_id) x)
    ) order by r.starts desc), '[]'::jsonb)
  into v_rounds
  from draws d join rounds r on r.id = d.round_id
  where d.group_id = p_group and (r.tip_close > now() or r.ends >= current_date - 40 or r.id = p_round);

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id, 'mode', r.mode,
    'done', not exists (select 1 from events e where e.id = any (d.event_ids) and e.outcome is null),
    'rows', (
      select coalesce(jsonb_object_agg(x.player_id, jsonb_build_array(x.points, x.hits)), '{}'::jsonb) from (
        select t.player_id,
          coalesce(sum(round(10000.0 / (case t.side when 'yes' then e.prob else 100 - e.prob end))) filter (where e.outcome = t.side), 0)::int points,
          count(*) filter (where e.outcome = t.side)::int hits
        from tips t join events e on e.id = t.event_id
        where t.group_id = p_group and t.round_id = r.id and t.event_id = any (d.event_ids)
        group by t.player_id) x),
    'ev', case when g.bots then (
      select coalesce(jsonb_agg(jsonb_build_array(e.id, e.prob, e.outcome)), '[]'::jsonb)
      from events e where e.id = any (d.event_ids)) end
    ) order by r.starts desc), '[]'::jsonb)
  into v_scores
  from draws d join rounds r on r.id = d.round_id
  where d.group_id = p_group and r.tip_close <= now();

  return jsonb_build_object('me', v, 'group', nd.group_json(g), 'members', v_members, 'rounds', v_rounds, 'scores', v_scores);
end $$;

-- Nur für den KI-Lauf: deutsche Fassungen der Ereignisse, deren Stichtag vorbei ist, die noch kein
-- Ergebnis haben, heute noch nicht geprüft wurden und die mindestens eine Gruppe gezogen hat.
create or replace function nd_due_events(p_today date) returns setof events
language sql stable security definer set search_path = public as $$
  select e.* from events e
  where e.lang = 'de' and e.outcome is null and e.deadline < p_today
    and (e.last_try is null or e.last_try < p_today)
    and exists (
      select 1 from draws d join events x on x.id = any (d.event_ids)
      where d.round_id = e.round_id and x.key = e.key)
  order by e.round_id, e.sub, e.id
$$;
revoke all on function nd_due_events from public, anon, authenticated;
grant execute on function nd_due_events to service_role;

-- Die Spielseite (Rolle anon) darf genau diese Funktionen aufrufen
revoke all on all functions in schema nd from public;
revoke all on function nd_register, nd_me, nd_create_group, nd_update_group, nd_join_group, nd_new_invite, nd_remove_member, nd_leave_group, nd_set_tip, nd_group_state from public;
grant execute on function nd_register, nd_me, nd_create_group, nd_update_group, nd_join_group, nd_new_invite, nd_remove_member, nd_leave_group, nd_set_tip, nd_group_state to anon, authenticated, service_role;
