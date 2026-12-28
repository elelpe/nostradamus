-- Einmal im SQL-Editor von Supabase ausführen. Ändert nur Funktionen und legt zwei Indizes an; Daten bleiben unberührt.

create index if not exists players_created on players (created_at);
create index if not exists groups_created on groups (created_at);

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

-- Die Spielseite (Rolle anon) darf genau diese Funktionen aufrufen
revoke all on all functions in schema nd from public;
revoke all on function nd_register, nd_me, nd_create_group, nd_update_group, nd_join_group, nd_new_invite, nd_remove_member, nd_leave_group, nd_set_tip, nd_group_state from public;
grant execute on function nd_register, nd_me, nd_create_group, nd_update_group, nd_join_group, nd_new_invite, nd_remove_member, nd_leave_group, nd_set_tip, nd_group_state to anon, authenticated, service_role;
