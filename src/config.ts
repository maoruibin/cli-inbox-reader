import { readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync } from 'node:fs';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const CONFIG_DIR = join(homedir(), '.gudong-inbox');
const CONFIG_FILE = join(CONFIG_DIR, 'config.json');
// Legacy path from the old name — we migrate it once if the new config is missing.
const LEGACY_CONFIG_FILE = join(homedir(), '.gudong-inbox', 'config.json');

export interface S3Config {
  endpoint: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  region: string;
  forcePathStyle: boolean;
}

export interface WebdavConfig {
  url: string;
  username: string;
  password: string;
}

export interface ParsedConfig {
  cloudType: 's3' | 'webdav';
  workDir: string;
  cacheTtlMs: number;
  s3?: S3Config;
  webdav?: WebdavConfig;
}

interface RawConfig {
  cloud_type?: string;
  work_dir?: string;
  cache_ttl_ms?: number;
  s3?: Partial<S3Config>;
  webdav?: Partial<WebdavConfig>;
}

/**
 * Load config: file first (~/.gudong-inbox/config.json), then env vars as fallback.
 * Env vars use the same names as the MCP version for compatibility.
 */
export function loadConfig(): ParsedConfig {
  let raw: RawConfig = {};

  // 1. Try config file, migrating from the legacy path on first run
  if (!existsSync(CONFIG_FILE) && existsSync(LEGACY_CONFIG_FILE)) {
    if (!existsSync(CONFIG_DIR)) mkdirSync(CONFIG_DIR, { recursive: true });
    renameSync(LEGACY_CONFIG_FILE, CONFIG_FILE);
    chmodSync(CONFIG_FILE, 0o600);
    process.stderr.write(
      `[gudong-inbox] migrated config from legacy path ~/.gudong-inbox/ to ~/.gudong-inbox/\n`,
    );
  }

  if (existsSync(CONFIG_FILE)) {
    const text = readFileSync(CONFIG_FILE, 'utf-8');
    raw = JSON.parse(text) as RawConfig;
  }

  // 2. Env vars fill gaps where config file values are missing
  const env = process.env;
  const cloudType = raw.cloud_type ?? env.CLOUD_TYPE;
  if (!cloudType || (cloudType !== 's3' && cloudType !== 'webdav')) {
    fail('CLOUD_TYPE must be "s3" or "webdav". Run `gudong-inbox config init` first.');
  }

  const workDir = raw.work_dir ?? env.WORK_DIR ?? 'inBox';
  const cacheTtlMs = raw.cache_ttl_ms ?? Number(env.CACHE_TTL_MS ?? 60000);

  if (cloudType === 's3') {
    const s3 = raw.s3 ?? {};
    const endpoint = s3.endpoint ?? env.S3_ENDPOINT;
    const bucket = s3.bucket ?? env.S3_BUCKET;
    const accessKey = s3.accessKey ?? env.S3_ACCESS_KEY;
    const secretKey = s3.secretKey ?? env.S3_SECRET_KEY;
    const region = s3.region ?? env.S3_REGION ?? 'auto';
    const forcePathStyle =
      s3.forcePathStyle != null ? s3.forcePathStyle : parseBool(env.S3_FORCE_PATH_STYLE, false);

    if (!endpoint) fail('S3_ENDPOINT is required. Run `gudong-inbox config init` first.');
    if (!bucket) fail('S3_BUCKET is required. Run `gudong-inbox config init` first.');
    if (!accessKey) fail('S3_ACCESS_KEY is required. Run `gudong-inbox config init` first.');
    if (!secretKey) fail('S3_SECRET_KEY is required. Run `gudong-inbox config init` first.');

    return {
      cloudType: 's3',
      workDir,
      cacheTtlMs,
      s3: { endpoint: ensureHttps(endpoint), bucket, accessKey, secretKey, region, forcePathStyle },
    };
  }

  // webdav
  const webdav = raw.webdav ?? {};
  const url = webdav.url ?? env.WEBDAV_URL;
  const username = webdav.username ?? env.WEBDAV_USERNAME;
  const password = webdav.password ?? env.WEBDAV_PASSWORD;

  if (!url) fail('WEBDAV_URL is required. Run `gudong-inbox config init` first.');
  if (!username) fail('WEBDAV_USERNAME is required. Run `gudong-inbox config init` first.');
  if (!password) fail('WEBDAV_PASSWORD is required. Run `gudong-inbox config init` first.');

  return {
    cloudType: 'webdav',
    workDir,
    cacheTtlMs,
    webdav: { url, username, password },
  };
}

export function saveConfig(cfg: RawConfig): void {
  if (!existsSync(CONFIG_DIR)) mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2) + '\n', 'utf-8');
  chmodSync(CONFIG_FILE, 0o600);
}

export function configExists(): boolean {
  return existsSync(CONFIG_FILE);
}

export function getConfigPath(): string {
  return CONFIG_FILE;
}

export function getConfigDir(): string {
  return CONFIG_DIR;
}

/**
 * Auto-prepend https:// if the endpoint is missing a protocol.
 * This prevents the "Invalid URL" error that plagued the MCP version.
 */
function ensureHttps(endpoint: string): string {
  if (endpoint.startsWith('http://') || endpoint.startsWith('https://')) return endpoint;
  return `https://${endpoint}`;
}

function parseBool(v: string | undefined, fallback: boolean): boolean {
  if (v == null) return fallback;
  return v === 'true' || v === '1';
}

function fail(msg: string): never {
  process.stderr.write(`[gudong-inbox] config error: ${msg}\n`);
  process.exit(1);
}
