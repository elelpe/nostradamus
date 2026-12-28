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
