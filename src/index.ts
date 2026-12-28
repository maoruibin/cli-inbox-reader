#!/usr/bin/env node

import { parseArgs } from 'node:util';
import { createRequire } from 'node:module';
import { loadConfig, saveConfig, configExists, getConfigPath, getConfigDir } from './config.js';
import { createCloudProvider, notesDirFor } from './cloud/factory.js';
import { NoteService } from './note/service.js';

// Read version from package.json so it stays in sync automatically.
const require = createRequire(import.meta.url);
const VERSION: string = require('../package.json').version;

function printHelp(): void {
  const text = `
gudong-inbox v${VERSION} — read and write your inBox notes from the command line.

Usage:
  gudong-inbox list [--limit N] [--since ISO] [--until ISO] [--field updated_at|created_at]
  gudong-inbox read --id <20-hex-id>
  gudong-inbox search --query "keyword" [--limit N]
  gudong-inbox tags
  gudong-inbox boxes
  gudong-inbox box create --name "生活"
  gudong-inbox box update --id <box-id> [--name "生活"] [--include-in-home true|false]
  gudong-inbox box delete --id <box-id> --confirm
  gudong-inbox create --content "text" [--title "title"] [--tag tag1] [--tag tag2] [--box name] [--box-id id] [--created-at ISO]
  gudong-inbox update --id <id> [--content "text"] [--title "title"] [--tag tag1] [--box name] [--box-id id] [--created-at ISO]
  gudong-inbox delete --id <id> --confirm
  gudong-inbox config init   Set up credentials (interactive or via flags)
  gudong-inbox config show   Show current config (secrets masked)
  gudong-inbox config test   Test connection to cloud storage
  gudong-inbox --version
  gudong-inbox --help

Examples:
  gudong-inbox list --limit 5
  gudong-inbox list --since 2026-06-25T00:00:00+08:00 --field created_at
  gudong-inbox search --query "Flutter" --limit 10
  gudong-inbox read --id b10a4576df11401c8673
  gudong-inbox create --content "hello world" --title "test" --tag idea
  gudong-inbox create --content "文章发布" --created-at "2026-11-01T09:00:00+08:00"   # 笔记时间=发布时间
  gudong-inbox update --id b10a4576df11401c8673 --created-at "2026-11-01T09:00:00+08:00"   # 改已有笔记的时间

Config:
  ~/.gudong-inbox/config.json  (primary, created by \`config init\`)
  Environment variables     (fallback: CLOUD_TYPE, S3_ENDPOINT, S3_BUCKET, ...)
`;
  console.log(text);
}

function output(data: unknown): void {
  console.log(JSON.stringify(data, null, 2));
}

function getService(): NoteService {
  const cfg = loadConfig();
  const cloud = createCloudProvider(cfg);
  const dir = notesDirFor(cfg.workDir, cfg.cloudType);
  return new NoteService(cloud, dir, { cacheTtlMs: cfg.cacheTtlMs, cacheDir: getConfigDir() });
}

// --- helpers for parseArgs ---
function getArg(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  return typeof v === 'string' ? v : undefined;
}

function getArgNumber(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  return typeof v === 'string' ? Number(v) : undefined;
}

function getArgArray(args: Record<string, unknown>, key: string): string[] | undefined {
  const v = args[key];
  if (Array.isArray(v)) return v as string[];
  if (typeof v === 'string') return [v];
  return undefined;
}

function getArgBool(args: Record<string, unknown>, key: string): boolean {
  const v = args[key];
  return v === true || v === 'true';
}

function getArgOptionalBool(args: Record<string, unknown>, key: string): boolean | undefined {
  const v = args[key];
  if (v === undefined) return undefined;
  if (v === true || v === 'true') return true;
  if (v === false || v === 'false') return false;
  return undefined;
}

// --- command handlers ---

async function cmdList(args: Record<string, unknown>): Promise<void> {
  const svc = getService();
  const limit = getArgNumber(args, 'limit') ?? 20;
  const since = getArg(args, 'since');
  const until = getArg(args, 'until');
  const field = (getArg(args, 'field') ?? 'updated_at') as 'updated_at' | 'created_at';
  const notes = await svc.listRecent({ limit, since, until, date_field: field });
  output({ count: notes.length, notes });
}

async function cmdRead(args: Record<string, unknown>): Promise<void> {
  const id = getArg(args, 'id');
  if (!id) return fail('--id is required');
  const svc = getService();
  const note = await svc.readById(id);
  if (!note) return fail(`note not found: ${id}`);
  output(note);
}

async function cmdSearch(args: Record<string, unknown>): Promise<void> {
  const query = getArg(args, 'query');
  if (!query) return fail('--query is required');
  const limit = getArgNumber(args, 'limit') ?? 20;
  const svc = getService();
  const notes = await svc.search(query, limit);
  output({ query, count: notes.length, notes });
}

async function cmdTags(): Promise<void> {
  const svc = getService();
  const tags = await svc.listTags();
  output({ count: tags.length, tags });
}

async function cmdBoxes(): Promise<void> {
  const svc = getService();
  output(await svc.listBoxes());
}

async function cmdBoxCreate(args: Record<string, unknown>): Promise<void> {
  const name = getArg(args, 'name');
  if (!name) return fail('--name is required');
  const svc = getService();
  const result = await svc.createBox(name);
  output({ success: true, ...result });
}

async function cmdBoxUpdate(args: Record<string, unknown>): Promise<void> {
  const id = getArg(args, 'id');
  if (!id) return fail('--id is required');
  const includeInHome =
    getArgOptionalBool(args, 'include-in-home') ??
    getArgOptionalBool(args, 'include_in_home');
  const svc = getService();
  const box = await svc.updateBox({
    id,
    name: getArg(args, 'name'),
    includeInHome,
  });
  output({ success: true, box });
}

async function cmdBoxDelete(args: Record<string, unknown>): Promise<void> {
  const id = getArg(args, 'id');
  if (!id) return fail('--id is required');
  if (!getArgBool(args, 'confirm')) return fail('--confirm is required to delete');
  const svc = getService();
  const result = await svc.deleteBox(id);
  output({ success: true, ...result });
}

async function cmdCreate(args: Record<string, unknown>): Promise<void> {
  const content = getArg(args, 'content');
  if (!content) return fail('--content is required');
  const svc = getService();
  const result = await svc.createNote({
    content,
    title: getArg(args, 'title'),
    tags: getArgArray(args, 'tag'),
    box: getArg(args, 'box'),
    boxId: getArg(args, 'box-id') ?? getArg(args, 'box_id'),
    createdAt: getArg(args, 'created-at') ?? getArg(args, 'created_at'),
  });
  output({ success: true, ...result });
}

async function cmdUpdate(args: Record<string, unknown>): Promise<void> {
  const id = getArg(args, 'id');
  if (!id) return fail('--id is required');
  const svc = getService();
  const result = await svc.updateNote({
    id,
    content: getArg(args, 'content'),
    title: getArg(args, 'title'),
    tags: getArgArray(args, 'tag'),
    box: getArg(args, 'box'),
    boxId: getArg(args, 'box-id') ?? getArg(args, 'box_id'),
    createdAt: getArg(args, 'created-at') ?? getArg(args, 'created_at'),
  });
  output({ success: true, ...result });
}

async function cmdDelete(args: Record<string, unknown>): Promise<void> {
  const id = getArg(args, 'id');
  if (!id) return fail('--id is required');
  if (!getArgBool(args, 'confirm')) return fail('--confirm is required to delete');
  const svc = getService();
  const result = await svc.deleteNote(id);
  output({ success: true, ...result });
}

// --- config commands ---

async function cmdConfigInit(args: Record<string, unknown>): Promise<void> {
  const cloudType = getArg(args, 'cloud-type') ?? getArg(args, 'cloud_type');
  if (!cloudType) {
    console.log(`
gudong-inbox config init

Usage:
  gudong-inbox config init --cloud-type s3 \\
    --endpoint https://s3.example.com \\
    --bucket my-bucket \\
    --access-key AKID... \\
    --secret-key SECRET... \\
    [--region cn-south-1] \\
    [--force-path-style] \\
    [--work-dir inBox]

  gudong-inbox config init --cloud-type webdav \\
    --url https://dav.example.com/path \\
    --username user \\
    --password pass \\
    [--work-dir inBox]
`);
    return;
  }

  const workDir = getArg(args, 'work-dir') ?? getArg(args, 'work_dir') ?? 'inBox';
  const cfg: Record<string, unknown> = { cloud_type: cloudType, work_dir: workDir };

  if (cloudType === 's3') {
    const endpoint = getArg(args, 'endpoint');
    const bucket = getArg(args, 'bucket');
    const accessKey = getArg(args, 'access-key') ?? getArg(args, 'access_key');
    const secretKey = getArg(args, 'secret-key') ?? getArg(args, 'secret_key');
    const region = getArg(args, 'region') ?? 'auto';
    const forcePathStyle = args['force-path-style'] === true || args['force-path-style'] === 'true';

    if (!endpoint) return fail('--endpoint is required');
    if (!bucket) return fail('--bucket is required');
    if (!accessKey) return fail('--access-key is required');
    if (!secretKey) return fail('--secret-key is required');

    cfg.s3 = { endpoint, bucket, accessKey, secretKey, region, forcePathStyle };
  } else if (cloudType === 'webdav') {
    const url = getArg(args, 'url');
    const username = getArg(args, 'username');
    const password = getArg(args, 'password');
    if (!url) return fail('--url is required');
    if (!username) return fail('--username is required');
    if (!password) return fail('--password is required');
    cfg.webdav = { url, username, password };
  } else {
    return fail(`unknown cloud type: ${cloudType}`);
  }

  saveConfig(cfg);
  console.log(`Config saved to ${getConfigPath()}`);
}

async function cmdConfigShow(): Promise<void> {
 if (!configExists()) {
    console.log('No config found. Run `gudong-inbox config init` first.');
    return;
  }
  const { readFileSync } = await import('node:fs');
  const text = readFileSync(getConfigPath(), 'utf-8');
  const cfg = JSON.parse(text);
  // Mask secrets
  if (cfg.s3) {
    if (cfg.s3.accessKey) cfg.s3.accessKey = mask(cfg.s3.accessKey);
    if (cfg.s3.secretKey) cfg.s3.secretKey = '***';
  }
  if (cfg.webdav) {
    if (cfg.webdav.password) cfg.webdav.password = '***';
  }
  output(cfg);
}

function mask(s: string): string {
  if (s.length <= 4) return '***';
  return s.slice(0, 2) + '***' + s.slice(-2);
}

async function cmdConfigTest(): Promise<void> {
  const cfg = loadConfig();
  const cloud = createCloudProvider(cfg);
  const dir = notesDirFor(cfg.workDir, cfg.cloudType);
  const svc = new NoteService(cloud, dir, { cacheTtlMs: 0 });
  const notes = await svc.fetchAll();
  output({
    status: 'ok',
    cloud_type: cfg.cloudType,
    work_dir: cfg.workDir,
    notes_dir: dir,
    total_notes: notes.length,
  });
}

function fail(msg: string): void {
  console.error(`[gudong-inbox] ${msg}`);
  process.exit(1);
}

// --- main ---

function main(): void {
  const argv = process.argv.slice(2);

  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    printHelp();
    return;
  }

  if (argv[0] === '--version' || argv[0] === '-v') {
    console.log(VERSION);
    return;
  }

  const command = argv[0];
  const rest = argv.slice(1);

  // For multi-value options like --tag, parseArgs needs special handling
  // We use { multiple: true } for --tag only

  if (command === 'config') {
    const subCmd = rest[0] ?? '';
    const configArgs = rest.slice(1);
    if (subCmd === 'init') {
      const { values } = parseArgs({
        args: configArgs,
        options: {
          'cloud-type': { type: 'string' },
          'cloud_type': { type: 'string' },
          endpoint: { type: 'string' },
          bucket: { type: 'string' },
          'access-key': { type: 'string' },
          'access_key': { type: 'string' },
          'secret-key': { type: 'string' },
          'secret_key': { type: 'string' },
          region: { type: 'string' },
          'force-path-style': { type: 'boolean' },
          url: { type: 'string' },
          username: { type: 'string' },
          password: { type: 'string' },
          'work-dir': { type: 'string' },
          'work_dir': { type: 'string' },
        },
        allowNegative: true,
      });
      cmdConfigInit(values).catch((e) => fail((e as Error).message));
    } else if (subCmd === 'show') {
      cmdConfigShow().catch((e) => fail((e as Error).message));
    } else if (subCmd === 'test') {
      cmdConfigTest().catch((e) => fail((e as Error).message));
    } else {
      console.log('Usage: gudong-inbox config <init|show|test>');
    }
    return;
  }

  if (command === 'box') {
    const subCmd = rest[0] ?? '';
    const boxArgs = rest.slice(1);
    const { values } = parseArgs({
      args: boxArgs,
      options: {
        id: { type: 'string' },
        name: { type: 'string' },
        'include-in-home': { type: 'string' },
        include_in_home: { type: 'string' },
        confirm: { type: 'boolean' },
      },
      allowNegative: true,
    });
    if (subCmd === 'create') {
      cmdBoxCreate(values).catch((e) => fail((e as Error).message));
    } else if (subCmd === 'update') {
      cmdBoxUpdate(values).catch((e) => fail((e as Error).message));
    } else if (subCmd === 'delete') {
      cmdBoxDelete(values).catch((e) => fail((e as Error).message));
    } else {
      console.log('Usage: gudong-inbox box <create|update|delete>');
    }
    return;
  }

  const baseOptions: Record<string, { type: 'string' | 'boolean' }> = {
    limit: { type: 'string' },
    since: { type: 'string' },
    until: { type: 'string' },
    field: { type: 'string' },
    id: { type: 'string' },
    query: { type: 'string' },
    content: { type: 'string' },
    title: { type: 'string' },
    box: { type: 'string' },
    'box-id': { type: 'string' },
    box_id: { type: 'string' },
    'created-at': { type: 'string' },
    created_at: { type: 'string' },
    confirm: { type: 'boolean' },
  };

  // --tag can appear multiple times, needs { multiple: true }
  const hasTag = rest.includes('--tag');
  if (hasTag) {
    const { values } = parseArgs({
      args: rest,
      options: { ...baseOptions, tag: { type: 'string', multiple: true } },
      allowNegative: true,
    });
    const tagArr = values.tag as string[] | undefined;
    delete (values as Record<string, unknown>).tag;
    runCommand(command, values, tagArr).catch((e) => fail((e as Error).message));
  } else {
    const { values } = parseArgs({
      args: rest,
      options: baseOptions,
      allowNegative: true,
    });
    runCommand(command, values).catch((e) => fail((e as Error).message));
  }
}

async function runCommand(cmd: string, args: Record<string, unknown>, tags?: string[]): Promise<void> {
  if (tags) (args as Record<string, unknown>).tag = tags;
  switch (cmd) {
    case 'list': return cmdList(args);
    case 'read': return cmdRead(args);
    case 'search': return cmdSearch(args);
    case 'tags': return cmdTags();
    case 'boxes': return cmdBoxes();
    case 'create': return cmdCreate(args);
    case 'update': return cmdUpdate(args);
    case 'delete': return cmdDelete(args);
    default:
      console.error(`Unknown command: ${cmd}`);
      printHelp();
      process.exit(1);
  }
}

main();
