-- Fixtures Service schema (Amazon RDS for PostgreSQL). Owned by this service only (database-per-service).
-- Live scores are NOT here: they belong to the Scoring Service (DynamoDB MatchState / MatchEvents).

create table tournaments (
  id            bigint generated always as identity primary key,
  name          text not null check (length(name) between 3 and 120),
  organizer_id  text not null,              -- Cognito user sub
  start_date    date not null,
  end_date      date not null check (end_date >= start_date),
  format        text not null check (format in ('league', 'knockout', 'groups_knockout')),
  timezone      text not null default 'Asia/Thimphu',
  status        text not null default 'draft' check (status in ('draft', 'published', 'finished')),
  created_at    timestamptz not null default now()
);

-- Per tournament and sport: the points rules (FR6). Score values and periods come from the sport config.
create table sport_rules (
  tournament_id bigint not null references tournaments(id) on delete cascade,
  sport         text not null check (sport in ('football', 'basketball')),
  points_win    int not null default 3,
  points_draw   int not null default 1,
  points_loss   int not null default 0,
  primary key (tournament_id, sport)
);

-- Who may do what in which tournament (FR11). Read by the Lambda authorizer.
create table memberships (
  tournament_id bigint not null references tournaments(id) on delete cascade,
  user_id       text not null,
  role          text not null check (role in ('organizer', 'scorekeeper', 'official')),
  invited_by    text,
  created_at    timestamptz not null default now(),
  primary key (tournament_id, user_id, role)
);
create index memberships_user on memberships (user_id);

create table venues (
  id            bigint generated always as identity primary key,
  tournament_id bigint not null references tournaments(id) on delete cascade,
  name          text not null
);

create table teams (
  id            bigint generated always as identity primary key,
  tournament_id bigint not null references tournaments(id) on delete cascade,
  sport         text not null,
  code          text not null,
  name          text not null,
  group_code    text,
  slot          text,                 -- draw position, e.g. A1
  unique (tournament_id, sport, code)
);

create table players (
  id            uuid primary key default gen_random_uuid(),
  team_id       bigint not null references teams(id) on delete cascade,
  name          text not null,
  shirt_number  int
);

create table matches (
  id                 bigint generated always as identity primary key,
  tournament_id      bigint not null references tournaments(id) on delete cascade,
  number             int not null,                     -- match number as published
  sport              text not null,
  stage              text not null check (stage in ('group', 'round_of_16', 'quarter_final', 'semi_final', 'third_place', 'final')),
  group_code         text,
  slot_label         text,
  home_team_id       bigint references teams(id),
  away_team_id       bigint references teams(id),
  -- Knockout: where each side comes from until the teams are known.
  home_source        text check (home_source in ('group_winner', 'group_runner_up', 'match_winner', 'match_loser')),
  home_source_group  text,
  home_source_match  bigint references matches(id),
  away_source        text check (away_source in ('group_winner', 'group_runner_up', 'match_winner', 'match_loser')),
  away_source_group  text,
  away_source_match  bigint references matches(id),
  venue_id           bigint references venues(id),
  kickoff_at         timestamptz not null,
  notes              text,
  unique (tournament_id, number)
);
create index matches_tournament on matches (tournament_id, kickoff_at);

-- Fans following a team for alerts (FR8). The SNS subscription ARN is kept so it can be removed.
create table follows (
  team_id           bigint not null references teams(id) on delete cascade,
  email             text not null,
  subscription_arn  text,
  created_at        timestamptz not null default now(),
  primary key (team_id, email)
);
