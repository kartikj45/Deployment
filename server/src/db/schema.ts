import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

let dbInstance: DatabaseSync | null = null;

export function getDataDir(): string {
  const dir = process.env.COPADO_DATA_DIR
    ? path.resolve(process.env.COPADO_DATA_DIR)
    : path.resolve(process.cwd(), 'data');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;
  const dbPath = path.join(getDataDir(), 'copado_git.db');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  initSchema(db);
  dbInstance = db;
  return db;
}

export function newId(prefix = ''): string {
  const raw = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  return prefix ? `${prefix}_${raw}` : raw;
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS orgs (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      org_id TEXT,
      instance_url TEXT,
      login_url TEXT NOT NULL DEFAULT 'https://test.salesforce.com',
      username TEXT,
      org_type TEXT NOT NULL DEFAULT 'SANDBOX',
      auth_method TEXT NOT NULL DEFAULT 'DEMO',
      encrypted_secret TEXT,
      connection_status TEXT NOT NULL DEFAULT 'DISCONNECTED',
      last_checked_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pipelines (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      git_provider TEXT NOT NULL DEFAULT 'LOCAL',
      git_repo_url TEXT NOT NULL,
      local_repo_path TEXT NOT NULL,
      encrypted_git_token TEXT,
      main_branch TEXT NOT NULL DEFAULT 'main',
      source_dir TEXT NOT NULL DEFAULT 'force-app/main/default',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS environments (
      id TEXT PRIMARY KEY,
      pipeline_id TEXT NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      org_id TEXT REFERENCES orgs(id) ON DELETE SET NULL,
      git_branch TEXT NOT NULL,
      env_type TEXT NOT NULL DEFAULT 'DEV',
      pos_x REAL NOT NULL DEFAULT 0,
      pos_y REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pipeline_connections (
      id TEXT PRIMARY KEY,
      pipeline_id TEXT NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
      source_env_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
      target_env_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
      require_validation INTEGER NOT NULL DEFAULT 1,
      test_level TEXT NOT NULL DEFAULT 'NoTestRun',
      auto_back_promote INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_stories (
      id TEXT PRIMARY KEY,
      pipeline_id TEXT NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
      story_key TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      developer TEXT DEFAULT 'Developer',
      environment_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
      feature_branch TEXT NOT NULL,
      base_commit_sha TEXT,
      latest_commit_sha TEXT,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_story_metadata (
      id TEXT PRIMARY KEY,
      user_story_id TEXT NOT NULL REFERENCES user_stories(id) ON DELETE CASCADE,
      metadata_type TEXT NOT NULL,
      api_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      action TEXT NOT NULL DEFAULT 'ADD',
      commit_sha TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS promotions (
      id TEXT PRIMARY KEY,
      pipeline_id TEXT NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
      promotion_key TEXT NOT NULL,
      name TEXT NOT NULL,
      source_env_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
      target_env_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
      promotion_branch TEXT NOT NULL,
      base_commit_sha TEXT,
      head_commit_sha TEXT,
      is_back_promotion INTEGER NOT NULL DEFAULT 0,
      test_level TEXT NOT NULL DEFAULT 'NoTestRun',
      check_only INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      delta_summary_json TEXT,
      sf_deploy_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS promotion_stories (
      id TEXT PRIMARY KEY,
      promotion_id TEXT NOT NULL REFERENCES promotions(id) ON DELETE CASCADE,
      user_story_id TEXT NOT NULL REFERENCES user_stories(id) ON DELETE CASCADE,
      merge_order INTEGER NOT NULL DEFAULT 0,
      merge_status TEXT NOT NULL DEFAULT 'PENDING'
    );

    CREATE TABLE IF NOT EXISTS promotion_conflicts (
      id TEXT PRIMARY KEY,
      promotion_id TEXT NOT NULL REFERENCES promotions(id) ON DELETE CASCADE,
      user_story_id TEXT REFERENCES user_stories(id) ON DELETE SET NULL,
      file_path TEXT NOT NULL,
      base_content TEXT NOT NULL DEFAULT '',
      ours_content TEXT NOT NULL DEFAULT '',
      theirs_content TEXT NOT NULL DEFAULT '',
      resolved_content TEXT,
      status TEXT NOT NULL DEFAULT 'UNRESOLVED',
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      pipeline_id TEXT,
      promotion_id TEXT,
      user_story_id TEXT,
      job_type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'QUEUED',
      logs_json TEXT NOT NULL DEFAULT '[]',
      result_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
}
