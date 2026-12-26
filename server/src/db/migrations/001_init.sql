CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  team_a TEXT NOT NULL,
  team_b TEXT NOT NULL,
  max_overs INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'completed')),
  cycle INT NOT NULL DEFAULT 1,
  next_seq BIGINT NOT NULL DEFAULT 1,
  current_innings INT NOT NULL DEFAULT 1 CHECK (current_innings IN (1, 2)),
  innings1_team TEXT NOT NULL,
  innings2_team TEXT NOT NULL,
  target INT,
  result_text TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS balls (
  id BIGSERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle INT NOT NULL,
  seq BIGINT NOT NULL,
  innings INT NOT NULL CHECK (innings IN (1, 2)),
  over_num INT NOT NULL,
  ball_in_over INT NOT NULL,
  is_legal BOOLEAN NOT NULL,
  batter TEXT NOT NULL,
  non_striker TEXT NOT NULL,
  bowler TEXT NOT NULL,
  runs_batter INT NOT NULL DEFAULT 0,
  runs_extras INT NOT NULL DEFAULT 0,
  extra_type TEXT CHECK (extra_type IN ('wide', 'noball', 'bye', 'legbye')),
  total_runs INT NOT NULL,
  is_wicket BOOLEAN NOT NULL DEFAULT FALSE,
  wicket_type TEXT,
  dismissed_batter TEXT,
  team_runs INT NOT NULL,
  team_wickets INT NOT NULL,
  legal_balls INT NOT NULL,
  commentary TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (match_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls (match_id, seq);
CREATE INDEX IF NOT EXISTS idx_balls_match_cycle_seq ON balls (match_id, cycle, seq);

CREATE TABLE IF NOT EXISTS predictions (
  id UUID PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle INT NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  innings INT NOT NULL CHECK (innings IN (1, 2)),
  over_num INT NOT NULL,
  bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  points_awarded INT,
  settled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (match_id, cycle, user_id, innings, over_num)
);

CREATE INDEX IF NOT EXISTS idx_predictions_lookup
  ON predictions (match_id, cycle, innings, over_num);

CREATE TABLE IF NOT EXISTS chat_messages (
  id UUID PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_name TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_match_created
  ON chat_messages (match_id, created_at DESC);

CREATE TABLE IF NOT EXISTS innings_summaries (
  id UUID PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle INT NOT NULL,
  innings INT NOT NULL CHECK (innings IN (1, 2)),
  summary_text TEXT NOT NULL,
  highlights JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (match_id, cycle, innings)
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id UUID PRIMARY KEY,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  endpoint TEXT NOT NULL UNIQUE,
  keys_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
