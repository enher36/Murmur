export const migrations = [
  `
CREATE TABLE users (
id TEXT PRIMARY KEY,
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
login TEXT NOT NULL UNIQUE,
password_hash TEXT NOT NULL,
role TEXT NOT NULL CHECK(role IN ('admin','user')),
disabled INTEGER NOT NULL CHECK(disabled IN (0,1))
) STRICT;
CREATE TABLE sessions (
id TEXT PRIMARY KEY,
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
token_hash TEXT NOT NULL UNIQUE,
device_id TEXT NOT NULL,
expires_at INTEGER NOT NULL,
revoked_at INTEGER
) STRICT;
CREATE TABLE sources (
id TEXT PRIMARY KEY,
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
name TEXT NOT NULL,
kind TEXT NOT NULL,
root TEXT NOT NULL,
config_json TEXT NOT NULL CHECK(json_valid(config_json) AND json_type(config_json)='object'),
secret_ref TEXT REFERENCES source_secrets ON DELETE SET NULL,
enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
delivery TEXT NOT NULL CHECK(delivery IN ('auto','proxy','redirect')),
scan_generation INTEGER NOT NULL DEFAULT 0,
last_success_at INTEGER
) STRICT;
CREATE TABLE source_secrets (
id TEXT PRIMARY KEY,
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
source_id TEXT NOT NULL REFERENCES sources ON DELETE CASCADE UNIQUE,
key_version INTEGER NOT NULL,
nonce BLOB NOT NULL CHECK(length(nonce)=12),
ciphertext BLOB NOT NULL,
auth_tag BLOB NOT NULL CHECK(length(auth_tag)=16)
) STRICT;
CREATE TABLE scans (
id TEXT PRIMARY KEY,
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
source_id TEXT NOT NULL REFERENCES sources ON DELETE CASCADE,
generation INTEGER NOT NULL,
state TEXT NOT NULL CHECK(state IN ('queued','running','failed','succeeded','cancelled')),
cursor_json TEXT CHECK(cursor_json IS NULL OR (json_valid(cursor_json) AND json_type(cursor_json)='object')),
counters_json TEXT NOT NULL CHECK(json_valid(counters_json) AND json_type(counters_json)='object'),
lease_until INTEGER,
error_code TEXT,
started_at INTEGER NOT NULL,
finished_at INTEGER,
UNIQUE(source_id,generation)
) STRICT;
CREATE TABLE works (
id TEXT PRIMARY KEY,
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
source_id TEXT NOT NULL REFERENCES sources ON DELETE CASCADE,
root_key TEXT NOT NULL,
external_code TEXT,
title TEXT NOT NULL,
summary TEXT,
release_date TEXT CHECK(date(release_date) IS release_date),
rating TEXT,
cover_id TEXT REFERENCES covers,
confidence REAL NOT NULL CHECK(confidence BETWEEN 0 AND 1),
state TEXT NOT NULL CHECK(state IN ('available','missing')),
seen_generation INTEGER NOT NULL,
revision INTEGER NOT NULL DEFAULT 1,
UNIQUE(source_id,root_key)
) STRICT;
CREATE TABLE tracks (
id TEXT PRIMARY KEY,
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
work_id TEXT NOT NULL REFERENCES works ON DELETE CASCADE,
file_key TEXT NOT NULL,
provider_id TEXT,
fingerprint TEXT,
title TEXT NOT NULL,
disc_no INTEGER NOT NULL,
sort_no INTEGER NOT NULL,
mime TEXT NOT NULL,
codec TEXT,
size_bytes INTEGER NOT NULL CHECK(size_bytes>=0),
duration_ms INTEGER CHECK(duration_ms>=0),
etag TEXT,
mtime INTEGER,
state TEXT NOT NULL CHECK(state IN ('available','missing')),
seen_generation INTEGER NOT NULL,
UNIQUE(work_id,file_key),
UNIQUE(work_id,id)
) STRICT;
CREATE TABLE subtitles (
id TEXT PRIMARY KEY,
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
track_id TEXT NOT NULL REFERENCES tracks ON DELETE CASCADE,
file_key TEXT NOT NULL,
format TEXT NOT NULL CHECK(format IN ('lrc','vtt','srt')),
lang TEXT,
offset_ms INTEGER NOT NULL DEFAULT 0,
etag TEXT,
seen_generation INTEGER NOT NULL,
state TEXT NOT NULL CHECK(state IN ('available','missing')),
UNIQUE(track_id,file_key)
) STRICT;
CREATE TABLE metadata_fields (
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
work_id TEXT NOT NULL REFERENCES works ON DELETE CASCADE,
field TEXT NOT NULL,
value_json TEXT NOT NULL CHECK(json_valid(value_json)),
provider TEXT NOT NULL,
confidence REAL NOT NULL CHECK(confidence BETWEEN 0 AND 1),
locked INTEGER NOT NULL CHECK(locked IN (0,1)),
fetched_at INTEGER NOT NULL,
PRIMARY KEY(work_id,field)
) STRICT;
CREATE TABLE covers (
id TEXT PRIMARY KEY,
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
content_hash TEXT NOT NULL UNIQUE,
relative_path TEXT NOT NULL UNIQUE,
mime TEXT NOT NULL,
size_bytes INTEGER NOT NULL CHECK(size_bytes>=0),
fetched_at INTEGER NOT NULL,
upstream_etag TEXT
) STRICT;
CREATE TABLE scrape_jobs (
id TEXT PRIMARY KEY,
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
work_id TEXT NOT NULL REFERENCES works ON DELETE CASCADE,
policy_json TEXT NOT NULL CHECK(json_valid(policy_json) AND json_type(policy_json)='object'),
state TEXT NOT NULL CHECK(state IN ('queued','running','failed','succeeded','cancelled')),
attempts INTEGER NOT NULL DEFAULT 0,
next_run_at INTEGER NOT NULL,
lease_until INTEGER,
lease_token TEXT,
error_code TEXT,
created_at INTEGER NOT NULL,
finished_at INTEGER
) STRICT;
CREATE TABLE playback_progress (
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
work_id TEXT NOT NULL,
track_id TEXT NOT NULL,
position_ms INTEGER NOT NULL CHECK(position_ms>=0),
completed INTEGER NOT NULL CHECK(completed IN (0,1)),
version INTEGER NOT NULL,
device_id TEXT NOT NULL,
PRIMARY KEY(user_id,track_id),
FOREIGN KEY(work_id,track_id) REFERENCES tracks(work_id,id)
) STRICT;
CREATE TABLE work_resume (
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
work_id TEXT NOT NULL,
track_id TEXT NOT NULL,
version INTEGER NOT NULL,
PRIMARY KEY(user_id,work_id),
FOREIGN KEY(user_id,track_id) REFERENCES playback_progress(user_id,track_id) ON DELETE CASCADE,
FOREIGN KEY(work_id,track_id) REFERENCES tracks(work_id,id)
) STRICT;
CREATE TABLE favorites (
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
work_id TEXT NOT NULL REFERENCES works ON DELETE CASCADE,
created_at INTEGER NOT NULL,
PRIMARY KEY(user_id,work_id)
) STRICT;
CREATE TABLE playlists (
id TEXT PRIMARY KEY,
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
name TEXT NOT NULL,
revision INTEGER NOT NULL DEFAULT 1,
created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE playlist_items (
id TEXT PRIMARY KEY,
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
playlist_id TEXT NOT NULL REFERENCES playlists ON DELETE CASCADE,
track_id TEXT NOT NULL REFERENCES tracks,
ordinal INTEGER NOT NULL,
UNIQUE(playlist_id,ordinal)
) STRICT;
CREATE TABLE tags (
id TEXT PRIMARY KEY,
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
name TEXT NOT NULL,
normalized_name TEXT NOT NULL UNIQUE
) STRICT;
CREATE TABLE work_tags (
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
work_id TEXT NOT NULL REFERENCES works ON DELETE CASCADE,
tag_id TEXT NOT NULL REFERENCES tags ON DELETE CASCADE,
PRIMARY KEY(work_id,tag_id)
) STRICT;
CREATE TABLE circles (
id TEXT PRIMARY KEY,
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
name TEXT NOT NULL,
normalized_name TEXT NOT NULL UNIQUE
) STRICT;
CREATE TABLE work_circles (
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
work_id TEXT NOT NULL REFERENCES works ON DELETE CASCADE,
circle_id TEXT NOT NULL REFERENCES circles ON DELETE CASCADE,
PRIMARY KEY(work_id,circle_id)
) STRICT;
CREATE TABLE vas (
id TEXT PRIMARY KEY,
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
name TEXT NOT NULL,
normalized_name TEXT NOT NULL UNIQUE
) STRICT;
CREATE TABLE work_vas (
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
work_id TEXT NOT NULL REFERENCES works ON DELETE CASCADE,
va_id TEXT NOT NULL REFERENCES vas ON DELETE CASCADE,
PRIMARY KEY(work_id,va_id)
) STRICT;
CREATE TRIGGER source_secret_owner BEFORE UPDATE OF secret_ref ON sources
WHEN NEW.secret_ref IS NOT NULL AND NOT EXISTS (SELECT 1 FROM source_secrets WHERE id=NEW.secret_ref AND source_id=NEW.id)
BEGIN SELECT RAISE(ABORT,'INVALID_SECRET_OWNER'); END;
CREATE INDEX library ON works(state,release_date,id);
CREATE INDEX codes ON works(external_code);
CREATE INDEX track_order ON tracks(work_id,disc_no,sort_no);
CREATE INDEX objects ON tracks(provider_id);
CREATE INDEX fingerprints ON tracks(fingerprint);
CREATE INDEX by_tag ON work_tags(tag_id,work_id);
CREATE INDEX by_circle ON work_circles(circle_id,work_id);
CREATE INDEX by_va ON work_vas(va_id,work_id);
CREATE INDEX resume_order ON work_resume(user_id,updated_at);
CREATE INDEX due ON scrape_jobs(state,next_run_at);
CREATE UNIQUE INDEX active_scan ON scans(source_id) WHERE state IN ('queued','running');
CREATE UNIQUE INDEX active_job ON scrape_jobs(work_id) WHERE state IN ('queued','running');
CREATE TRIGGER duration_INSERT BEFORE INSERT ON playback_progress
WHEN NEW.position_ms > (SELECT duration_ms FROM tracks WHERE id=NEW.track_id)
BEGIN SELECT RAISE(ABORT,'POSITION_OUT_OF_RANGE'); END;
CREATE TRIGGER duration_UPDATE BEFORE UPDATE ON playback_progress
WHEN NEW.position_ms > (SELECT duration_ms FROM tracks WHERE id=NEW.track_id)
BEGIN SELECT RAISE(ABORT,'POSITION_OUT_OF_RANGE'); END;
`,
`
ALTER TABLE scrape_jobs RENAME TO old_jobs;
CREATE TABLE scrape_jobs (
id TEXT PRIMARY KEY,
updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
work_id TEXT NOT NULL REFERENCES works ON DELETE CASCADE,
policy_json TEXT NOT NULL CHECK(json_valid(policy_json) AND json_type(policy_json)='object'),
state TEXT NOT NULL CHECK(state IN ('queued','running','failed','succeeded','cancelled','retry_wait','needs_review')),
attempts INTEGER NOT NULL DEFAULT 0,
next_run_at INTEGER NOT NULL,
lease_until INTEGER,
lease_token TEXT,
error_code TEXT,
created_at INTEGER NOT NULL,
finished_at INTEGER,
candidates_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(candidates_json) AND json_type(candidates_json)='array'),
confidence REAL CHECK(confidence BETWEEN 0 AND 1)
) STRICT;
INSERT INTO scrape_jobs SELECT *, '[]', NULL FROM old_jobs;
DROP TABLE old_jobs;
CREATE INDEX due ON scrape_jobs(state,next_run_at);
CREATE UNIQUE INDEX active_job ON scrape_jobs(work_id) WHERE state IN ('queued','running','retry_wait');
`,
`ALTER TABLE subtitles ADD COLUMN cache_hash TEXT;`,
`CREATE TABLE translation_providers (
  id TEXT PRIMARY KEY,
  updated_at INTEGER NOT NULL,
  name TEXT NOT NULL,
  protocol TEXT NOT NULL CHECK(protocol IN ('openai','anthropic')),
  base_url TEXT NOT NULL,
  model TEXT NOT NULL,
  target_lang TEXT NOT NULL DEFAULT 'zh-CN',
  system_prompt TEXT,
  temperature REAL NOT NULL DEFAULT 0.2 CHECK(temperature BETWEEN 0 AND 2),
  batch_size INTEGER NOT NULL DEFAULT 35 CHECK(batch_size BETWEEN 1 AND 100),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0,1)),
  key_version INTEGER NOT NULL,
  nonce BLOB NOT NULL CHECK(length(nonce)=12),
  ciphertext BLOB NOT NULL,
  auth_tag BLOB NOT NULL CHECK(length(auth_tag)=16)
) STRICT;
CREATE UNIQUE INDEX translation_default ON translation_providers(is_default) WHERE is_default=1;
CREATE TABLE subtitle_translations (
  id TEXT PRIMARY KEY,
  source_hash TEXT NOT NULL,
  target_lang TEXT NOT NULL,
  provider_name TEXT NOT NULL,
  model TEXT NOT NULL,
  translations_json TEXT NOT NULL CHECK(json_valid(translations_json) AND json_type(translations_json)='array'),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(source_hash,target_lang)
) STRICT;`,
`CREATE TABLE asr_providers (
  id TEXT PRIMARY KEY,
  updated_at INTEGER NOT NULL,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  model TEXT NOT NULL,
  language TEXT,
  prompt TEXT,
  response_format TEXT NOT NULL DEFAULT 'verbose_json' CHECK(response_format IN ('verbose_json','vtt','srt','json')),
  max_file_bytes INTEGER NOT NULL DEFAULT 26214400 CHECK(max_file_bytes BETWEEN 1048576 AND 536870912),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0,1)),
  key_version INTEGER NOT NULL,
  nonce BLOB NOT NULL CHECK(length(nonce)=12),
  ciphertext BLOB NOT NULL,
  auth_tag BLOB NOT NULL CHECK(length(auth_tag)=16)
) STRICT;
CREATE UNIQUE INDEX default_asr_provider ON asr_providers(is_default) WHERE is_default=1;
CREATE TABLE asr_jobs (
  id TEXT PRIMARY KEY,
  work_id TEXT REFERENCES works ON DELETE CASCADE,
  track_id TEXT REFERENCES tracks ON DELETE CASCADE,
  ephemeral_key TEXT,
  provider_id TEXT NOT NULL,
  language TEXT,
  auto_translate INTEGER NOT NULL DEFAULT 0 CHECK(auto_translate IN (0,1)),
  target_lang TEXT,
  translation_provider_id TEXT,
  state TEXT NOT NULL CHECK(state IN ('queued','running','translating','succeeded','failed','cancelled')),
  subtitle_id TEXT,
  cache_hash TEXT,
  cue_count INTEGER,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER
) STRICT;
CREATE UNIQUE INDEX active_asr_track ON asr_jobs(track_id)
  WHERE track_id IS NOT NULL AND state IN ('queued','running','translating');
CREATE UNIQUE INDEX active_asr_ephemeral ON asr_jobs(ephemeral_key)
  WHERE ephemeral_key IS NOT NULL AND state IN ('queued','running','translating');
CREATE INDEX queued_asr ON asr_jobs(state,created_at);`,
`CREATE TABLE auth_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  registration_mode TEXT NOT NULL DEFAULT 'closed' CHECK(registration_mode IN ('closed','invite','open')),
  single_user_mode INTEGER NOT NULL DEFAULT 0 CHECK(single_user_mode IN (0,1)),
  updated_at INTEGER NOT NULL
) STRICT;
INSERT INTO auth_settings(id,updated_at) VALUES(1,CAST(unixepoch('subsec')*1000 AS INTEGER));
CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  code_prefix TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('admin','user')),
  note TEXT,
  max_uses INTEGER NOT NULL DEFAULT 1 CHECK(max_uses >= 1),
  used_count INTEGER NOT NULL DEFAULT 0 CHECK(used_count >= 0),
  expires_at INTEGER,
  revoked_at INTEGER,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
) STRICT;
ALTER TABLE sessions ADD COLUMN device_name TEXT;
ALTER TABLE sessions ADD COLUMN ip TEXT;
ALTER TABLE sessions ADD COLUMN created_at INTEGER;
ALTER TABLE sessions ADD COLUMN last_seen_at INTEGER;
ALTER TABLE users ADD COLUMN created_at INTEGER;
CREATE INDEX sessions_user ON sessions(user_id,expires_at);`,
`CREATE TABLE proxy_servers (
 id TEXT PRIMARY KEY, updated_at INTEGER NOT NULL, name TEXT NOT NULL,
 protocol TEXT NOT NULL CHECK(protocol IN ('http','https','socks5')),
 host TEXT NOT NULL, port INTEGER NOT NULL CHECK(port BETWEEN 1 AND 65535),
 username TEXT, key_version INTEGER, nonce BLOB CHECK(nonce IS NULL OR length(nonce)=12),
 ciphertext BLOB, auth_tag BLOB CHECK(auth_tag IS NULL OR length(auth_tag)=16),
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
 is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0,1)),
 CHECK((key_version IS NULL AND nonce IS NULL AND ciphertext IS NULL AND auth_tag IS NULL)
 OR (key_version IS NOT NULL AND nonce IS NOT NULL AND ciphertext IS NOT NULL AND auth_tag IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX default_proxy_server ON proxy_servers(is_default) WHERE is_default=1;
CREATE TABLE proxy_routing (
 id INTEGER PRIMARY KEY CHECK(id=1),
 asmrone TEXT NOT NULL DEFAULT 'direct', dlsite TEXT NOT NULL DEFAULT 'direct',
 translation TEXT NOT NULL DEFAULT 'direct', asr TEXT NOT NULL DEFAULT 'direct',
 cloud TEXT NOT NULL DEFAULT 'direct',
 bypass_local INTEGER NOT NULL DEFAULT 1 CHECK(bypass_local IN (0,1)), updated_at INTEGER NOT NULL
) STRICT;
INSERT INTO proxy_routing(id,updated_at) VALUES(1,unixepoch()*1000);`,
];
