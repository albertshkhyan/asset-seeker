import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { DB_PATH, HOME_DIR } from "./config.js";
import type { AnalysisResult, AssetSummary, MediaType } from "./types.js";

let db: DatabaseSync | undefined;

/** Opens the cache database once per process and creates its tables. */
export function getDb(): DatabaseSync {
  if (db) return db;
  fs.mkdirSync(HOME_DIR, { recursive: true });
  db = new DatabaseSync(DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS assets (
      source TEXT NOT NULL,
      asset_id TEXT NOT NULL,
      media_type TEXT NOT NULL,
      data TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (source, asset_id)
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS assets_fts USING fts5(
      source UNINDEXED, asset_id UNINDEXED, title, tags, categories, description,
      tokenize = 'porter unicode61'
    );
    CREATE TABLE IF NOT EXISTS catalog_sync (
      source TEXT NOT NULL,
      scope TEXT NOT NULL,
      synced_at INTEGER NOT NULL,
      PRIMARY KEY (source, scope)
    );
    CREATE TABLE IF NOT EXISTS research_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      brief TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      result TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS analyses (
      path TEXT PRIMARY KEY,
      source TEXT,
      asset_id TEXT,
      variant TEXT,
      kind TEXT NOT NULL,
      data TEXT NOT NULL,
      analyzed_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS analyses_asset ON analyses (source, asset_id);
    CREATE TABLE IF NOT EXISTS api_calls (
      source TEXT NOT NULL,
      at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS api_calls_source_at ON api_calls (source, at);
    CREATE TABLE IF NOT EXISTS response_cache (
      source TEXT NOT NULL,
      key TEXT NOT NULL,
      data TEXT NOT NULL,
      fetched_at INTEGER NOT NULL,
      PRIMARY KEY (source, key)
    );
  `);
  return db;
}

export function catalogAge(source: string, scope: string): number | undefined {
  const row = getDb()
    .prepare("SELECT synced_at FROM catalog_sync WHERE source = ? AND scope = ?")
    .get(source, scope) as { synced_at: number } | undefined;
  return row ? Date.now() - row.synced_at : undefined;
}

/** Replaces one source's cached catalog for one media type, and its full-text index rows. */
export function replaceCatalog(source: string, mediaType: MediaType, assets: AssetSummary[]): void {
  const database = getDb();
  const now = Date.now();
  database.exec("BEGIN");
  try {
    database
      .prepare(
        "DELETE FROM assets_fts WHERE source = ? AND asset_id IN (SELECT asset_id FROM assets WHERE source = ? AND media_type = ?)"
      )
      .run(source, source, mediaType);
    database.prepare("DELETE FROM assets WHERE source = ? AND media_type = ?").run(source, mediaType);
    const insertAsset = database.prepare(
      "INSERT OR REPLACE INTO assets (source, asset_id, media_type, data, updated_at) VALUES (?, ?, ?, ?, ?)"
    );
    const insertFts = database.prepare(
      "INSERT INTO assets_fts (source, asset_id, title, tags, categories, description) VALUES (?, ?, ?, ?, ?, ?)"
    );
    for (const asset of assets) {
      insertAsset.run(source, asset.asset_id, asset.media_type, JSON.stringify(asset), now);
      insertFts.run(
        source,
        asset.asset_id,
        asset.title,
        [...asset.tags, asset.asset_id.replace(/[_-]+/g, " ")].join(" "),
        asset.categories.join(" "),
        asset.description ?? ""
      );
    }
    database
      .prepare("INSERT OR REPLACE INTO catalog_sync (source, scope, synced_at) VALUES (?, ?, ?)")
      .run(source, mediaType, now);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export interface CatalogHit {
  asset: AssetSummary;
  /** bm25 score: lower is a better match. */
  score: number;
}

/** Full-text search over cached catalogs. Title matches weigh most, then tags, categories, description. */
export function searchCatalog(source: string, ftsQuery: string, mediaTypes: MediaType[], limit: number): CatalogHit[] {
  if (mediaTypes.length === 0) return [];
  const placeholders = mediaTypes.map(() => "?").join(", ");
  const rows = getDb()
    .prepare(
      `SELECT a.data AS data, bm25(assets_fts, 0, 0, 10.0, 5.0, 3.0, 1.0) AS score
       FROM assets_fts
       JOIN assets a ON a.source = assets_fts.source AND a.asset_id = assets_fts.asset_id
       WHERE assets_fts MATCH ? AND a.source = ? AND a.media_type IN (${placeholders})
       ORDER BY score
       LIMIT ?`
    )
    .all(ftsQuery, source, ...mediaTypes, limit) as { data: string; score: number }[];
  return rows.map(row => ({ asset: JSON.parse(row.data) as AssetSummary, score: row.score }));
}

export function saveResearchRun(brief: string, result: unknown): number {
  const info = getDb()
    .prepare("INSERT INTO research_runs (brief, created_at, result) VALUES (?, ?, ?)")
    .run(brief, Date.now(), JSON.stringify(result));
  return Number(info.lastInsertRowid);
}

export function saveAnalysis(
  filePath: string,
  link: { source?: string; asset_id?: string; variant?: string },
  result: AnalysisResult
): void {
  getDb()
    .prepare(
      "INSERT OR REPLACE INTO analyses (path, source, asset_id, variant, kind, data, analyzed_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
    .run(filePath, link.source ?? null, link.asset_id ?? null, link.variant ?? null, result.kind, JSON.stringify(result), Date.now());
}

export interface StoredAnalysis {
  variant: string | null;
  result: AnalysisResult;
}

export function analysesFor(source: string, assetId: string): StoredAnalysis[] {
  const rows = getDb()
    .prepare("SELECT variant, data FROM analyses WHERE source = ? AND asset_id = ? ORDER BY analyzed_at DESC")
    .all(source, assetId) as { variant: string | null; data: string }[];
  return rows.map(row => ({ variant: row.variant, result: JSON.parse(row.data) as AnalysisResult }));
}

/** Cached API response for live-search sources, so repeat research does not spend rate-limited requests. */
export function getCachedResponse(source: string, key: string, maxAgeMs: number): string | undefined {
  const row = getDb()
    .prepare("SELECT data, fetched_at FROM response_cache WHERE source = ? AND key = ?")
    .get(source, key) as { data: string; fetched_at: number } | undefined;
  return row && Date.now() - row.fetched_at < maxAgeMs ? row.data : undefined;
}

export function putCachedResponse(source: string, key: string, data: string): void {
  getDb()
    .prepare("INSERT OR REPLACE INTO response_cache (source, key, data, fetched_at) VALUES (?, ?, ?, ?)")
    .run(source, key, data, Date.now());
}

const HOUR_MS = 60 * 60 * 1000;

/** Requests a source has received from this machine in the last hour, by AssetSeeker's own count. */
export function apiCallsLastHour(source: string): number {
  const row = getDb()
    .prepare("SELECT COUNT(*) AS n FROM api_calls WHERE source = ? AND at >= ?")
    .get(source, Date.now() - HOUR_MS) as { n: number };
  return row.n;
}

/**
 * Records one request against a source's hourly budget, or refuses it when the budget is spent.
 * For sources that report no quota headers, so AssetSeeker never pushes a key past its limit.
 */
export function reserveApiCall(source: string, label: string, perHour: number): void {
  const database = getDb();
  const now = Date.now();
  database.prepare("DELETE FROM api_calls WHERE at < ?").run(now - 24 * HOUR_MS);
  const row = database
    .prepare("SELECT COUNT(*) AS n, MIN(at) AS first FROM api_calls WHERE source = ? AND at >= ?")
    .get(source, now - HOUR_MS) as { n: number; first: number | null };
  if (row.n >= perHour) {
    const minutes = Math.max(1, Math.ceil(((row.first ?? now) + HOUR_MS - now) / 60_000));
    throw new Error(
      `${label} request budget is used up (${perHour} an hour). The next request is possible in about ${minutes} minutes. Cached searches still work.`
    );
  }
  database.prepare("INSERT INTO api_calls (source, at) VALUES (?, ?)").run(source, now);
}
