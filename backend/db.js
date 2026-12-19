/**
 * Yogatik AI — SQLite persistence layer
 * Replaces all in-memory Maps with durable SQLite tables.
 * Uses better-sqlite3 (synchronous, file-based SQLite).
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '.env') });
const DB_PATH = process.env.SQLITE_DB_PATH || path.join(__dirname, 'data', 'app.db');

fs.mkdirSync(path.dirname(path.resolve(DB_PATH)), { recursive: true });

const db = new Database(DB_PATH, { verbose: console.log });
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

export default db;

/**
 * Run all schema migrations in order.
 */
export function runMigrations() {
  const migrations = [
    // Users table
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      name TEXT DEFAULT '',
      firebase_uid TEXT,
      settings TEXT NOT NULL DEFAULT '{}',
      role TEXT DEFAULT 'user',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,

    // Chats table
    `CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT DEFAULT 'New Chat',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )`,

    // Chat messages table
    `CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('user','assistant','system')),
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
    )`,

    // Bots table
    `CREATE TABLE IF NOT EXISTS bots (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      system_prompt TEXT DEFAULT '',
      model TEXT DEFAULT 'gpt-4o-mini',
      temperature REAL DEFAULT 0.7,
      max_tokens INTEGER DEFAULT 2000,
      is_active INTEGER DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )`,

    // Generation jobs table
    `CREATE TABLE IF NOT EXISTS generation_jobs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      status TEXT DEFAULT 'pending' CHECK (status IN ('pending','running','completed','failed','cancelled')),
      result TEXT,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      completed_at INTEGER,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )`,

    // Research jobs table
    `CREATE TABLE IF NOT EXISTS research_jobs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      status TEXT DEFAULT 'pending' CHECK (status IN ('pending','running','completed','failed','cancelled')),
      result TEXT,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      completed_at INTEGER,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )`,

    // Canvas docs table
    `CREATE TABLE IF NOT EXISTS canvas_docs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT DEFAULT 'Untitled Canvas',
      content TEXT DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )`,

    // Task docs table
    `CREATE TABLE IF NOT EXISTS task_docs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT DEFAULT 'Untitled Task',
      content TEXT DEFAULT '{}',
      status TEXT DEFAULT 'todo',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )`,

    // File docs table
    `CREATE TABLE IF NOT EXISTS file_docs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      filename TEXT NOT NULL,
      mime_type TEXT,
      size INTEGER DEFAULT 0,
      url TEXT,
      file_path TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )`,

    // Session docs table
    `CREATE TABLE IF NOT EXISTS session_docs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      content TEXT DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )`,

    // Web docs table
    `CREATE TABLE IF NOT EXISTS web_docs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      url TEXT NOT NULL,
      title TEXT,
      content TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )`,

    // API keys table
    `CREATE TABLE IF NOT EXISTS api_keys (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      key_hash TEXT NOT NULL,
      name TEXT,
      last_used_at INTEGER,
      created_at INTEGER NOT NULL,
      expires_at INTEGER,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )`,

    // User sessions table
    `CREATE TABLE IF NOT EXISTS user_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      token TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )`,

    // Indexes for common queries
    `CREATE INDEX IF NOT EXISTS idx_chats_user_id ON chats(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_chat_messages_chat_id ON chat_messages(chat_id)`,
    `CREATE INDEX IF NOT EXISTS idx_bots_user_id ON bots(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_generation_jobs_user_id ON generation_jobs(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_research_jobs_user_id ON research_jobs(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_canvas_docs_user_id ON canvas_docs(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_task_docs_user_id ON task_docs(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_file_docs_user_id ON file_docs(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_session_docs_user_id ON session_docs(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_web_docs_user_id ON web_docs(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_api_keys_user_id ON api_keys(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions(expires_at)`,
  ];

  const now = Date.now();
  for (const sql of migrations) {
    db.exec(sql);
  }

  // Backfill: add missing columns to existing tables
  try {
    const userCols = db.prepare("PRAGMA table_info(users)").all().map((r) => r.name);
    if (!userCols.includes('name')) {
      db.prepare('ALTER TABLE users ADD COLUMN name TEXT DEFAULT \'\'').run();
      console.log('[db] Added missing column: users.name');
    }
    if (!userCols.includes('settings')) {
      db.prepare("ALTER TABLE users ADD COLUMN settings TEXT NOT NULL DEFAULT '{}' ").run();
      console.log('[db] Added missing column: users.settings');
    }
    if (!userCols.includes('firebase_uid')) {
      db.prepare('ALTER TABLE users ADD COLUMN firebase_uid TEXT').run();
      console.log('[db] Added missing column: users.firebase_uid');
    }
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_firebase_uid ON users(firebase_uid) WHERE firebase_uid IS NOT NULL');
  } catch (_e) {
    // Table may not exist yet; migrations already created it
  }

  try {
    const fileCols = db.prepare("PRAGMA table_info(file_docs)").all().map((r) => r.name);
    if (!fileCols.includes('file_path')) {
      db.prepare('ALTER TABLE file_docs ADD COLUMN file_path TEXT').run();
      console.log('[db] Added missing column: file_docs.file_path');
    }
  } catch (_e) {
    // The file_docs table is created above if this is a new database.
  }

  console.log(`[db] Migrations complete. ${migrations.length} migration(s) applied.`);
}

/**
 * Prune expired sessions and old completed jobs.
 * Call this on a schedule.
 */
export function pruneExpiredData() {
  const now = Date.now();
  const oneDayAgo = now - 24 * 60 * 60 * 1000;
  const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;

  // Remove expired sessions
  const deletedSessions = db.prepare(
    'DELETE FROM user_sessions WHERE expires_at < ?'
  ).run(now);

  // Remove old completed/failed jobs (keep last 7 days)
  const deletedGenJobs = db.prepare(
    'DELETE FROM generation_jobs WHERE status IN (?, ?, ?) AND updated_at < ?'
  ).run('completed', 'failed', 'cancelled', sevenDaysAgo);

  const deletedResearchJobs = db.prepare(
    'DELETE FROM research_jobs WHERE status IN (?, ?, ?) AND updated_at < ?'
  ).run('completed', 'failed', 'cancelled', sevenDaysAgo);

  if (deletedSessions.changes > 0 || deletedGenJobs.changes > 0 || deletedResearchJobs.changes > 0) {
    console.log(`[db] Pruned: ${deletedSessions.changes} sessions, ` +
      `${deletedGenJobs.changes} generation jobs, ` +
      `${deletedResearchJobs.changes} research jobs`);
  }
}

/**
 * Close the database connection (for graceful shutdown).
 */
export function closeDb() {
  db.close();
  console.log('[db] Database connection closed.');
}
