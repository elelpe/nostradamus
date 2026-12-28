-- Zieht für eine Gruppe die Ereignisse aller Runden, auf die noch getippt werden kann:
-- zufällig aus dem Pool, reihum über die gewählten Unterkategorien. Solange das Tippfenster offen ist,
-- wird eine zu kleine Ziehung ergänzt, sobald der Pool gewachsen ist. Gezogenes bleibt gezogen.
create or replace function nd.draw(p_group uuid) returns void
language plpgsql security definer set search_path = public as $$
declare g groups; r rounds; v_have text[]; v_ids text[]; v_max int;
begin
  select * into g from groups where id = p_group;
  for r in select ro.* from rounds ro where ro.tip_close > now()
  loop
    select d.event_ids into v_have from draws d where d.group_id = p_group and d.round_id = r.id;
    v_have := coalesce(v_have, '{}');
    v_max := least(nd.max_events(r.mode), (g.counts->>r.mode)::int);
    continue when cardinality(v_have) >= v_max;
    select array_agg(id) into v_ids from (
      select id from (
        select e.id, random() tie,
          row_number() over (partition by e.sub order by random())
            + (select count(*) from events h where h.id = any (v_have) and h.sub = e.sub) rn
        from events e
        where e.round_id = r.id and e.lang = g.lang and e.sub = any (g.subs) and e.id <> all (v_have)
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

