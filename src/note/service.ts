import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CloudProvider, NoteFile } from '../cloud/types.js';
import type {
  BoxMeta,
  BoxesManifest,
  BoxSummary,
  NoteDetail,
  NoteJson,
  NoteSummary,
  TagCount,
} from './types.js';
import { toLocalTime } from './types.js';
import { parseNote } from './parser.js';

const PREVIEW_LEN = 200;
const DEFAULT_BOX_ID = 'box-default-inbox';
const DEFAULT_BOX_NAME = 'inBox';

/**
 * Extract tags from note content, matching the Flutter app's behavior.
 * Matches #tag, #parent/child/subchild, and Chinese tags (#标签).
 * Returns full paths (e.g. "parent/child") for each tag found.
 */
export function extractTagsFromContent(content: string): string[] {
  const regex = /#([\w\u4e00-\u9fa5]+(?:\/[\w\u4e00-\u9fa5]+)*)/g;
  const tags = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = regex.exec(content)) !== null) {
    tags.add(m[1]);
  }
  return Array.from(tags);
}

/**
 * Merge explicit tags (--tag) with tags extracted from content.
 * Deduplicates while preserving order (explicit tags first).
 */
function mergeTags(explicitTags: string[] | undefined, content: string): string[] {
  const extracted = extractTagsFromContent(content);
  const result: string[] = [];
  const seen = new Set<string>();
  for (const t of explicitTags ?? []) {
    if (!seen.has(t)) {
      result.push(t);
      seen.add(t);
    }
  }
  for (const t of extracted) {
    if (!seen.has(t)) {
      result.push(t);
      seen.add(t);
    }
  }
  return result;
}

export interface NoteServiceOptions {
  cacheTtlMs: number;
  /** Optional directory for persistent incremental cache.json (matches xiexia/moushi CLIs). */
  cacheDir?: string;
  /** injected for tests */
  now?: () => number;
}

interface DiskCacheEntry {
  etag?: string;
  lastModified?: number;
  size?: number;
  note: NoteJson;
}

interface DiskCacheFile {
  version: number;
  files: Record<string, DiskCacheEntry>;
}

const FETCH_CONCURRENCY = 10;

/**
 * Thrown when a write conflicts with a newer remote version.
 * The caller should re-fetch and retry (or abort and surface the conflict).
 */
export class ConflictError extends Error {
  readonly remoteUpdatedAt: string;
  readonly localUpdatedAt: string;
  readonly noteId: string;

  constructor(noteId: string, localUpdatedAt: string, remoteUpdatedAt: string) {
    super(
      `conflict: note ${noteId} was modified remotely at ${remoteUpdatedAt}, ` +
      `but local copy was from ${localUpdatedAt}. Re-fetch and retry.`,
    );
    this.name = 'ConflictError';
    this.noteId = noteId;
    this.localUpdatedAt = localUpdatedAt;
    this.remoteUpdatedAt = remoteUpdatedAt;
  }
}

export class NoteService {
  private cache: { ts: number; notes: NoteJson[] } | null = null;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly cachePath: string | null;
  private inflight: Promise<NoteJson[]> | null = null;

  constructor(
    private readonly cloud: CloudProvider,
    private readonly notesDir: string,
    opts: NoteServiceOptions,
  ) {
    this.ttlMs = opts.cacheTtlMs;
    this.now = opts.now ?? Date.now;
    this.cachePath = opts.cacheDir ? join(opts.cacheDir, 'cache.json') : null;
  }

  private loadDiskCache(): DiskCacheFile {
    if (!this.cachePath || !existsSync(this.cachePath)) {
      return { version: 1, files: {} };
    }
    try {
      const parsed = JSON.parse(readFileSync(this.cachePath, 'utf-8')) as DiskCacheFile;
      if (parsed && typeof parsed.files === 'object' && parsed.files !== null) {
        return { version: 1, files: parsed.files };
      }
    } catch {
      // Corrupt cache — rebuild transparently
    }
    return { version: 1, files: {} };
  }

  private saveDiskCache(cache: DiskCacheFile): void {
    if (!this.cachePath) return;
    try {
      const dir = join(this.cachePath, '..');
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      const tmp = `${this.cachePath}.tmp.${process.pid}`;
      writeFileSync(tmp, JSON.stringify(cache), 'utf-8');
      renameSync(tmp, this.cachePath);
    } catch {
      // Non-fatal cache write failure
    }
  }

  private fingerprintMatch(cached: DiskCacheEntry | undefined, f: NoteFile): boolean {
    if (!cached) return false;
    if (f.etag && cached.etag) return f.etag === cached.etag;
    const remoteMs = f.lastModified ? f.lastModified.getTime() : undefined;
    if (remoteMs !== undefined && cached.lastModified !== undefined) {
      return remoteMs === cached.lastModified && (f.size === undefined || cached.size === f.size);
    }
    return false;
  }

  invalidate(): void {
    this.cache = null;
  }

  private boxesKey(): string {
    const normalized = this.notesDir.replace(/\/+$/g, '');
    if (normalized === 'notes') return 'boxes.json';
    if (normalized.endsWith('/notes')) {
      const base = normalized.slice(0, -'/notes'.length);
      return base ? `${base}/boxes.json` : '/boxes.json';
    }
    return `${normalized}/boxes.json`;
  }

  private defaultBox(now = this.now()): BoxMeta {
    return {
      box_id: DEFAULT_BOX_ID,
      name: DEFAULT_BOX_NAME,
      include_in_home: true,
      sort_index: 0,
      is_default: true,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
  }

  private normalizeManifest(raw?: Partial<BoxesManifest> | null): BoxesManifest {
    const now = this.now();
    const byId = new Map<string, BoxMeta>();
    const boxes = Array.isArray(raw?.boxes) ? raw.boxes : [];
    for (const rawBox of boxes) {
      const box = parseBox(rawBox);
      if (!box) continue;
      const existing = byId.get(box.box_id);
      if (!existing || (box.updated_at ?? 0) >= (existing.updated_at ?? 0)) {
        byId.set(box.box_id, box);
      }
    }

    const defaultBox = byId.get(DEFAULT_BOX_ID);
    if (defaultBox) {
      defaultBox.name = defaultBox.name || DEFAULT_BOX_NAME;
      defaultBox.include_in_home = true;
      defaultBox.is_default = true;
      defaultBox.deleted_at = null;
      defaultBox.sort_index = defaultBox.sort_index ?? 0;
      defaultBox.created_at = defaultBox.created_at ?? now;
      defaultBox.updated_at = defaultBox.updated_at ?? now;
    } else {
      byId.set(DEFAULT_BOX_ID, this.defaultBox(now));
    }

    const normalizedBoxes = Array.from(byId.values()).sort(compareBoxes);
    return {
      ver: typeof raw?.ver === 'number' && Number.isFinite(raw.ver) ? raw.ver : 1,
      updated_at:
        typeof raw?.updated_at === 'number' && Number.isFinite(raw.updated_at)
          ? raw.updated_at
          : now,
      boxes: normalizedBoxes,
    };
  }

  private async readBoxesManifest(): Promise<BoxesManifest> {
    const key = this.boxesKey();
    try {
      const buf = await this.cloud.readNote(key);
      const raw = JSON.parse(buf.toString('utf-8')) as Partial<BoxesManifest>;
      return this.normalizeManifest(raw);
    } catch (e) {
      if (isMissingObjectError(e)) return this.normalizeManifest(null);
      throw new Error(`failed to read ${key}: ${errorMessage(e)}`);
    }
  }

  private boxIdForNote(note: NoteJson, activeByName: Map<string, BoxMeta>): string {
    if (note.content.box_id) return note.content.box_id;
    const legacyName = legacyBoxName(note);
    if (legacyName) {
      return activeByName.get(legacyName)?.box_id ?? `legacy:${legacyName}`;
    }
    return DEFAULT_BOX_ID;
  }

  private summaryForVirtualBox(boxId: string, note: NoteJson): BoxSummary {
    const isLegacy = boxId.startsWith('legacy:');
    return {
      box_id: isLegacy ? null : boxId,
      name: isLegacy ? boxId.slice('legacy:'.length) : note.content.box ?? boxId,
      include_in_home: true,
      sort_index: Number.MAX_SAFE_INTEGER,
      is_default: false,
      is_legacy: isLegacy,
      created_at: null,
      updated_at: null,
      deleted_at: null,
      count: 0,
    };
  }

  private async assertBoxManifestCurrent(localUpdatedAt: number): Promise<void> {
    const key = this.boxesKey();
    try {
      const buf = await this.cloud.readNote(key);
      const remote = JSON.parse(buf.toString('utf-8')) as Partial<BoxesManifest>;
      if (
        typeof remote.updated_at === 'number' &&
        Number.isFinite(remote.updated_at) &&
        remote.updated_at > localUpdatedAt
      ) {
        throw new Error(
          `conflict: ${key} was modified remotely at ${remote.updated_at}, ` +
            `but local copy was from ${localUpdatedAt}. Re-fetch and retry.`,
        );
      }
    } catch (e) {
      if (isMissingObjectError(e)) return;
      throw e;
    }
  }

  private async writeBoxesManifest(manifest: BoxesManifest): Promise<BoxesManifest> {
    await this.assertBoxManifestCurrent(manifest.updated_at);
    const normalized = this.normalizeManifest({ ...manifest, updated_at: this.now() });
    const toWrite: BoxesManifest = {
      ...normalized,
      boxes: normalized.boxes.filter((b) => b.box_id !== DEFAULT_BOX_ID),
    };
    await this.cloud.writeNote(
      this.boxesKey(),
      Buffer.from(JSON.stringify(toWrite, null, 2), 'utf-8'),
    );
    return normalized;
  }

  private async boxNameMap(): Promise<Map<string, string>> {
    const manifest = await this.readBoxesManifest();
    return new Map(
      manifest.boxes
        .filter((box) => !box.deleted_at)
        .map((box) => [box.box_id, box.name]),
    );
  }

  private generateBoxId(): string {
    return `box-${randomBytes(10).toString('hex').slice(0, 20)}`;
  }

  /**
   * 解析笔记归属的盒子。返回 null 表示"无盒子"。
   *
   * 无盒子的语义（sync README 规则）：
   * - 不传 box/boxId → null（真的无盒子）
   * - 传入历史兼容值（box-default-inbox / inBox）→ null（新客户端按无盒子处理）
   * - tombstone box 没有名字兜底 → null（已删除的盒子，笔记变为无盒子）
   */
  private async resolveBox(params: {
    box?: string | null;
    boxId?: string | null;
  } = {}): Promise<BoxMeta | null> {
    const name = params.box?.trim() || null;
    const id = params.boxId?.trim() || null;

    // 无盒子：不指定就是真的无盒子，不兜底成 box-default-inbox
    if (!name && !id) return null;
    // 历史兼容值（box-default-inbox / inBox）：按无盒子处理
    if (id === DEFAULT_BOX_ID || name === DEFAULT_BOX_NAME) return null;

    const manifest = await this.readBoxesManifest();
    const activeBoxes = manifest.boxes.filter((b) => !b.deleted_at);

    const tombstone = id ? manifest.boxes.find((b) => b.box_id === id && b.deleted_at) : null;
    if (tombstone && !name) return null;

    let changed = false;
    let box =
      (id ? activeBoxes.find((b) => b.box_id === id) : undefined) ??
      (name ? activeBoxes.find((b) => b.name === name) : undefined);

    if (!box) {
      const now = this.now();
      box = {
        box_id: tombstone ? this.generateBoxId() : id ?? this.generateBoxId(),
        name: name ?? DEFAULT_BOX_NAME,
        include_in_home: true,
        sort_index: nextSortIndex(manifest.boxes),
        is_default: false,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      };
      manifest.boxes.push(box);
      changed = true;
    } else if (name && box.name !== name) {
      box.name = name;
      box.updated_at = this.now();
      changed = true;
    }

    if (changed) {
      await this.writeBoxesManifest(manifest);
    }

    return box;
  }

  /**
   * Re-reads the note from cloud storage and throws ConflictError if
   * the remote updated_at is newer than what we cached (another device wrote first).
   * Pass the cached `existing` note — its updated_at is the baseline.
   */
  private async assertNoConflict(noteId: string, localUpdatedAt: string): Promise<void> {
    const key = `${this.notesDir}/note-${noteId}.json`;
    try {
      const buf = await this.cloud.readNote(key);
      const remote = parseNote(noteId, buf);
      if (remote.meta.updated_at > localUpdatedAt) {
        throw new ConflictError(noteId, localUpdatedAt, remote.meta.updated_at);
      }
    } catch (e) {
      if (e instanceof ConflictError) throw e;
      if (isMissingObjectError(e)) return;
      throw new Error(`failed to check conflict for ${key}: ${errorMessage(e)}`);
    }
  }

  async fetchAll(): Promise<NoteJson[]> {
    if (this.ttlMs > 0 && this.cache && this.now() - this.cache.ts < this.ttlMs) {
      return this.cache.notes;
    }
    if (this.inflight) return this.inflight;
    this.inflight = this.loadAll().finally(() => {
      this.inflight = null;
    });
    const notes = await this.inflight;
    if (this.ttlMs > 0) {
      this.cache = { ts: this.now(), notes };
    }
    return notes;
  }

  private async loadAll(): Promise<NoteJson[]> {
    const files = await this.cloud.listNotes(this.notesDir);
    const diskCache = this.loadDiskCache();
    const nextFiles: Record<string, DiskCacheEntry> = {};
    const notes: NoteJson[] = [];
    const missing: NoteFile[] = [];

    for (const f of files) {
      const cached = diskCache.files[f.id];
      if (this.fingerprintMatch(cached, f)) {
        nextFiles[f.id] = cached!;
        notes.push(cached!.note);
      } else {
        missing.push(f);
      }
    }

    let dirty = Object.keys(diskCache.files).length !== files.length - missing.length;
    if (missing.length > 0) {
      dirty = true;
      let cursor = 0;
      const workerCount = Math.min(FETCH_CONCURRENCY, missing.length);
      const workers = Array.from({ length: workerCount }, async () => {
        while (cursor < missing.length) {
          const idx = cursor++;
          const f = missing[idx];
          try {
            const buf = await this.cloud.readNote(f.key);
            const note = parseNote(f.id, buf);
            if (!note.meta.updated_at && f.lastModified) {
              note.meta.updated_at = f.lastModified.toISOString();
            }
            nextFiles[f.id] = {
              etag: f.etag,
              lastModified: f.lastModified ? f.lastModified.getTime() : undefined,
              size: f.size,
              note,
            };
            notes.push(note);
          } catch (err) {
            process.stderr.write(
              `[warn] skip ${f.key}: ${(err as Error).message}\n`,
            );
          }
        }
      });
      await Promise.all(workers);
    }

    if (dirty && this.cachePath) {
      this.saveDiskCache({ version: 1, files: nextFiles });
    }

    // ver=1 兼容：过滤掉 parent_id 不为空的散落批注文件
    // ver=2 中批注已内联到父笔记的 annotations 字段
    const filtered = notes.filter((n) => !n.parent_id);
    filtered.sort((a, b) => b.meta.updated_at.localeCompare(a.meta.updated_at));
    return filtered;
  }

  async listRecent(
    opts: { limit?: number; since?: string; until?: string; date_field?: 'updated_at' | 'created_at' } = {},
  ): Promise<NoteSummary[]> {
    const limit = opts.limit ?? 20;
    const field = opts.date_field ?? 'updated_at';
    const sinceMs = opts.since ? Date.parse(opts.since) : null;
    const untilMs = opts.until ? Date.parse(opts.until) : null;
    const all = await this.fetchAll();
    const filtered = all.filter((n) => {
      if (n.flags.is_removed) return false;
      const ts = Date.parse(n.meta[field]);
      if (!Number.isFinite(ts)) return false;
      if (sinceMs != null && ts < sinceMs) return false;
      if (untilMs != null && ts > untilMs) return false;
      return true;
    });
    const boxNames = await this.boxNameMap();
    return filtered.slice(0, limit).map((n) => toSummary(n, boxNames));
  }

  async readById(id: string): Promise<NoteDetail | null> {
    if (!/^[a-f0-9]{20}$/.test(id)) return null;
    const all = await this.fetchAll();
    const note = all.find((n) => n.id === id);
    if (!note) return null;
    const boxNames = await this.boxNameMap();
    return toDetail(note, boxNames);
  }

  async search(query: string, limit = 20): Promise<NoteSummary[]> {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const all = await this.fetchAll();
    const matched = all.filter((n) => {
      if (n.flags.is_removed) return false;
      const haystack = [
        n.content.title ?? '',
        n.content.content,
        ...n.content.tags,
        ...(n.annotations ?? []).map((a) => a.content),
      ]
        .join('\n')
        .toLowerCase();
      return haystack.includes(q);
    });
    const boxNames = await this.boxNameMap();
    return matched.slice(0, limit).map((n) => toSummary(n, boxNames));
  }

  async listTags(): Promise<TagCount[]> {
    const all = await this.fetchAll();
    const counter = new Map<string, number>();
    for (const n of all) {
      if (n.flags.is_removed) continue;
      for (const t of n.content.tags) {
        counter.set(t, (counter.get(t) ?? 0) + 1);
      }
    }
    return Array.from(counter.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  async createNote(params: {
    content: string;
    title?: string;
    tags?: string[];
    box?: string | null;
    boxId?: string | null;
    createdAt?: string | null;
  }): Promise<{ id: string; title: string | null; updated_at: string }> {
    const now = new Date(this.now()).toISOString();
    // --created-at: 自定义笔记时间（如发布时间）。任意 Date.parse 可解析值统一转 ISO UTC；
    // updated_at 仍取当前时刻，冲突检测语义不变。非法值直接报错不写云。
    let createdAt = now;
    if (params.createdAt != null && params.createdAt !== '') {
      const ms = Date.parse(params.createdAt);
      if (Number.isNaN(ms)) {
        throw new Error(
          `invalid created_at: "${params.createdAt}" (expect ISO 8601, e.g. 2026-11-01T09:00:00+08:00)`,
        );
      }
      createdAt = new Date(ms).toISOString();
    }
    const id = this.generateNoteId();
    const box = await this.resolveBox({ box: params.box, boxId: params.boxId });
    // sync README 规则：无盒子的根笔记不写 box_id（也不制造 box-default-inbox 历史兼容值）。
    // 只有显式指定盒子时才写 box_id。
    const note: NoteJson = {
      id,
      ver: 2,
      meta: {
        created_at: createdAt,
        updated_at: now,
        device_id: 'gudong-inbox-cli',
      },
      content: {
        content: params.content,
        title: params.title ?? null,
        tags: mergeTags(params.tags, params.content),
        ...(box ? { box_id: box.box_id } : {}),
        links: [],
        assets: [],
      },
      flags: {
        is_removed: false,
        is_top: false,
        favorite: false,
      },
      parent_id: null,
    };
    const key = `${this.notesDir}/note-${id}.json`;
    const body = Buffer.from(JSON.stringify(note, null, 2), 'utf-8');
    await this.cloud.writeNote(key, body);
    if (this.cache) {
      // Insert at front: loadAll sorts by updated_at desc, and this note is
      // now the newest. Keeping the cache sorted prevents listRecent from
      // slicing the freshly created note off the end.
      this.cache.notes.unshift(note);
    }
    return {
      id,
      title: note.content.title ?? null,
      updated_at: now,
    };
  }

  async updateNote(params: {
    id: string;
    content?: string;
    title?: string;
    tags?: string[];
    box?: string | null;
    boxId?: string | null;
    createdAt?: string | null;
  }): Promise<{ id: string; title: string | null; updated_at: string }> {
    // --created-at: 修改已有笔记时间。校验前置——非法值在触碰云端前直接报错，失败零副作用。
    let createdAtOverride: string | null = null;
    if (params.createdAt != null && params.createdAt !== '') {
      const ms = Date.parse(params.createdAt);
      if (Number.isNaN(ms)) {
        throw new Error(
          `invalid created_at: "${params.createdAt}" (expect ISO 8601, e.g. 2026-11-01T09:00:00+08:00)`,
        );
      }
      createdAtOverride = new Date(ms).toISOString();
    }
    const all = await this.fetchAll();
    const index = all.findIndex((n) => n.id === params.id);
    if (index === -1) {
      throw new Error(`note not found: ${params.id}`);
    }

    const existing = all[index];
    const now = new Date(this.now()).toISOString();

    // Merge: user-provided fields override, everything else stays
    // Resolve final content first so we can extract tags from it
    const finalContent = params.content !== undefined ? params.content : existing.content.content;

    // Tags: if the user passed explicit tags, merge them with content-extracted tags.
    // If they did NOT pass tags, preserve existing tags instead of overwriting them
    // with content-extracted tags (which would silently drop manually-set tags).
    const finalTags =
      params.tags !== undefined
        ? mergeTags(params.tags, finalContent)
        : existing.content.tags;

    // 盒子归属（sync README 规则）：
    // - 没传 box/boxId → 保留 existing.box_id / 旧版 existing.box 原样
    // - 显式指定 → resolveBox 返回新盒子；返回 null（含传入历史兼容值/空值）则清掉盒子
    const boxSpecified = params.box !== undefined || params.boxId !== undefined;
    const resolvedBox = boxSpecified
      ? await this.resolveBox({ box: params.box, boxId: params.boxId })
      : undefined; // undefined = 不动；null = 清空；BoxMeta = 改成新盒子

    const baseContent = {
      ...existing.content,
      content: params.content !== undefined ? params.content : existing.content.content,
      title: params.title !== undefined ? params.title : existing.content.title,
      tags: finalTags,
    };

    const updatedContent: NoteJson['content'] =
      boxSpecified
        ? resolvedBox
          ? { ...withoutLegacyBox(baseContent), box_id: resolvedBox.box_id }
          : withoutBoxId(withoutLegacyBox(baseContent)) // 显式清空
        : baseContent.box_id == null
          ? withoutBoxId(baseContent) // 旧版 box 字段继续保留，避免静默丢归属
          : baseContent; // 保留 existing.box_id

    const updated: NoteJson = {
      ...existing,
      meta: {
        ...existing.meta,
        updated_at: now,
        // 显式传 createdAt 才覆盖；不传走 ...existing.meta 原样保留
        ...(createdAtOverride ? { created_at: createdAtOverride } : {}),
      },
      content: updatedContent,
    };

    // Conflict detection: ensure no one else wrote to this note since we cached it
    await this.assertNoConflict(params.id, existing.meta.updated_at);

    const key = `${this.notesDir}/note-${params.id}.json`;
    const body = Buffer.from(JSON.stringify(updated, null, 2), 'utf-8');
    await this.cloud.writeNote(key, body);

    // Update cache: move the updated note to the front (it's now the newest)
    if (this.cache) {
      this.cache.notes.splice(index, 1);
      this.cache.notes.unshift(updated);
    }

    return {
      id: params.id,
      title: updated.content.title ?? null,
      updated_at: now,
    };
  }

  async deleteNote(id: string): Promise<{ id: string; deleted: boolean }> {
    const all = await this.fetchAll();
    const index = all.findIndex((n) => n.id === id);
    if (index === -1) {
      throw new Error(`note not found: ${id}`);
    }

    const existing = all[index];
    if (existing.flags.is_removed) {
      // Already removed — idempotent no-op (different from throw-on-nonexistent by design)
      return { id, deleted: false };
    }

    const now = new Date(this.now()).toISOString();
    const updated: NoteJson = {
      ...existing,
      meta: {
        ...existing.meta,
        updated_at: now,
      },
      flags: {
        ...existing.flags,
        is_removed: true,
      },
    };

    // Conflict detection: ensure no one else wrote to this note since we cached it
    await this.assertNoConflict(id, existing.meta.updated_at);

    const key = `${this.notesDir}/note-${id}.json`;
    const body = Buffer.from(JSON.stringify(updated, null, 2), 'utf-8');
    await this.cloud.writeNote(key, body);

    // Update cache: move the soft-deleted note to the front (updated_at is now)
    if (this.cache) {
      this.cache.notes.splice(index, 1);
      this.cache.notes.unshift(updated);
    }

    return { id, deleted: true };
  }

  async listBoxes(): Promise<{ count: number; boxes: BoxSummary[] }> {
    const manifest = await this.readBoxesManifest();
    const notes = await this.fetchAll();
    const active = manifest.boxes.filter((b) => !b.deleted_at);
    const byId = new Map<string, BoxSummary>();

    for (const box of active) {
      byId.set(box.box_id, { ...box, count: 0 });
    }

    const activeByName = new Map(active.map((b) => [b.name, b]));
    for (const note of notes) {
      if (note.flags.is_removed) continue;
      const boxId = this.boxIdForNote(note, activeByName);
      let summary = byId.get(boxId);
      if (!summary) {
        summary = this.summaryForVirtualBox(boxId, note);
        byId.set(boxId, summary);
      }
      summary.count += 1;
    }

    const boxes = Array.from(byId.values()).sort(compareBoxes);
    return { count: boxes.length, boxes };
  }

  async createBox(name: string): Promise<{ box: BoxSummary; created: boolean }> {
    const boxName = name.trim();
    if (!boxName) throw new Error('--name is required');
    const manifest = await this.readBoxesManifest();
    const existing = manifest.boxes.find((b) => !b.deleted_at && b.name === boxName);
    if (existing) {
      const counts = await this.listBoxes();
      return {
        box: counts.boxes.find((b) => b.box_id === existing.box_id) ?? { ...existing, count: 0 },
        created: false,
      };
    }

    const now = this.now();
    const box: BoxMeta = {
      box_id: this.generateBoxId(),
      name: boxName,
      include_in_home: true,
      sort_index: nextSortIndex(manifest.boxes),
      is_default: false,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    manifest.boxes.push(box);
    await this.writeBoxesManifest(manifest);
    return { box: { ...box, count: 0 }, created: true };
  }

  async updateBox(params: {
    id: string;
    name?: string;
    includeInHome?: boolean;
  }): Promise<BoxSummary> {
    const manifest = await this.readBoxesManifest();
    const box = manifest.boxes.find((b) => b.box_id === params.id && !b.deleted_at);
    if (!box) throw new Error(`box not found: ${params.id}`);

    const name = params.name?.trim();
    if (name) box.name = name;
    if (params.includeInHome !== undefined) {
      box.include_in_home = box.box_id === DEFAULT_BOX_ID ? true : params.includeInHome;
    }
    box.is_default = box.box_id === DEFAULT_BOX_ID;
    box.updated_at = this.now();
    await this.writeBoxesManifest(manifest);

    const list = await this.listBoxes();
    return list.boxes.find((b) => b.box_id === params.id) ?? { ...box, count: 0 };
  }

  async deleteBox(id: string): Promise<{ id: string; deleted: boolean; moved_notes: number }> {
    if (id === DEFAULT_BOX_ID) {
      throw new Error('default box cannot be deleted');
    }

    const manifest = await this.readBoxesManifest();
    const box = manifest.boxes.find((b) => b.box_id === id && !b.deleted_at);
    if (!box) return { id, deleted: false, moved_notes: 0 };

    const notes = await this.fetchAll();
    const now = new Date(this.now()).toISOString();
    let moved = 0;
    for (const note of notes) {
      // 只处理明确属于这个盒子的笔记（box_id 命中，或旧 box 名称命中）
      const noteBoxId = note.content.box_id ?? (note.content.box === box.name ? id : null);
      if (noteBoxId !== id) continue;
      // sync README：盒子删除时笔记变为无盒子（不是移到默认盒子）
      const updated: NoteJson = {
        ...note,
        meta: {
          ...note.meta,
          updated_at: now,
        },
        content: withoutBoxId(withoutLegacyBox(note.content)),
      };
      await this.assertNoConflict(note.id, note.meta.updated_at);
      await this.cloud.writeNote(
        `${this.notesDir}/note-${note.id}.json`,
        Buffer.from(JSON.stringify(updated, null, 2), 'utf-8'),
      );
      moved += 1;
      if (this.cache) {
        const index = this.cache.notes.findIndex((n) => n.id === note.id);
        if (index >= 0) this.cache.notes[index] = updated;
      }
    }

    box.deleted_at = this.now();
    box.updated_at = box.deleted_at;
    await this.writeBoxesManifest(manifest);
    return { id, deleted: true, moved_notes: moved };
  }

  private generateNoteId(): string {
    const existing = this.cache ? new Set(this.cache.notes.map((n) => n.id)) : new Set<string>();
    for (let i = 0; i < 10; i++) {
      const id = randomBytes(10).toString('hex').slice(0, 20);
      if (!existing.has(id)) return id;
    }
    throw new Error('failed to generate unique note id after 10 attempts');
  }
}

function toSummary(n: NoteJson, boxNames: Map<string, string>): NoteSummary {
  const content = n.content.content ?? '';
  const preview =
    content.length > PREVIEW_LEN ? `${content.slice(0, PREVIEW_LEN)}...` : content;
  const boxId = resolveBoxId(n, boxNames);
  return {
    id: n.id,
    title: n.content.title ?? null,
    updated_at: n.meta.updated_at,
    updated_at_local: toLocalTime(n.meta.updated_at),
    tags: n.content.tags,
    box_id: boxId,
    box: resolveBoxName(n, boxNames),
    content_preview: preview,
    annotations_count: n.annotations?.length ?? 0,
  };
}

function toDetail(n: NoteJson, boxNames: Map<string, string>): NoteDetail {
  const annotations: NoteDetail['annotations'] = (n.annotations ?? []).map((a) => ({
    id: a.id,
    content: a.content,
    title: a.title,
    tags: a.tags,
    assets: a.assets?.map((ast) => ({
      type: ast.type,
      path: ast.path,
      size: ast.size,
      mime_type: ast.mime_type,
      cloudUrl: ast.cloudUrl,
      storageType: ast.storageType,
    })),
    created_at: a.created_at,
    updated_at: a.updated_at,
    created_at_local: toLocalTime(a.created_at),
    updated_at_local: toLocalTime(a.updated_at),
    is_removed: a.is_removed,
  }));

  const boxId = resolveBoxId(n, boxNames);
  return {
    id: n.id,
    title: n.content.title ?? null,
    content: n.content.content,
    tags: n.content.tags,
    box_id: boxId,
    box: resolveBoxName(n, boxNames),
    links: n.content.links,
    assets: n.content.assets.map((a) => ({
      type: a.type,
      path: a.path,
      size: a.size,
      mime_type: a.mime_type,
      cloudUrl: a.cloudUrl,
      storageType: a.storageType,
    })),
    annotations,
    annotations_count: annotations.length,
    created_at: n.meta.created_at,
    updated_at: n.meta.updated_at,
    created_at_local: toLocalTime(n.meta.created_at),
    updated_at_local: toLocalTime(n.meta.updated_at),
    is_top: n.flags.is_top,
    favorite: n.flags.favorite,
    is_removed: n.flags.is_removed,
  };
}

function resolveBoxId(n: NoteJson, boxNames: Map<string, string>): string | null {
  if (n.content.box_id) return n.content.box_id;
  const legacyName = legacyBoxName(n);
  if (!legacyName) return DEFAULT_BOX_ID;
  for (const [id, name] of boxNames) {
    if (name === legacyName) return id;
  }
  return null;
}

function resolveBoxName(n: NoteJson, boxNames: Map<string, string>): string {
  if (n.content.box_id) {
    return boxNames.get(n.content.box_id) ?? n.content.box ?? n.content.box_id;
  }
  const legacyName = legacyBoxName(n);
  return legacyName ?? DEFAULT_BOX_NAME;
}

function legacyBoxName(n: NoteJson): string | null {
  const name = n.content.box?.trim();
  return name && name !== DEFAULT_BOX_NAME ? name : null;
}

function withoutLegacyBox(content: NoteJson['content']): NoteJson['content'] {
  const copy = { ...content };
  delete copy.box;
  return copy;
}

/** 清掉 box_id：笔记变为无盒子（sync README：盒子删除/清空时笔记应为无盒子） */
function withoutBoxId(content: NoteJson['content']): NoteJson['content'] {
  const copy = { ...content };
  delete copy.box_id;
  return copy;
}

function parseBox(raw: unknown): BoxMeta | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  const boxId = typeof obj.box_id === 'string' ? obj.box_id.trim() : '';
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!boxId || !name) return null;
  return {
    box_id: boxId,
    name,
    include_in_home: typeof obj.include_in_home === 'boolean' ? obj.include_in_home : true,
    sort_index: toNumberOrNull(obj.sort_index),
    is_default: typeof obj.is_default === 'boolean' ? obj.is_default : boxId === DEFAULT_BOX_ID,
    created_at: toNumberOrNull(obj.created_at),
    updated_at: toNumberOrNull(obj.updated_at),
    deleted_at: toNumberOrNull(obj.deleted_at),
  };
}

function toNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function nextSortIndex(boxes: Array<Pick<BoxMeta, 'sort_index'>>): number {
  const max = boxes.reduce((acc, box) => {
    const index = box.sort_index;
    return typeof index === 'number' && Number.isFinite(index) ? Math.max(acc, index) : acc;
  }, -1);
  return max + 1;
}

function compareBoxes(
  a: Pick<BoxSummary, 'box_id' | 'is_default' | 'sort_index' | 'name'>,
  b: Pick<BoxSummary, 'box_id' | 'is_default' | 'sort_index' | 'name'>,
): number {
  if (a.box_id === DEFAULT_BOX_ID) return -1;
  if (b.box_id === DEFAULT_BOX_ID) return 1;
  if ((a.is_default ?? false) !== (b.is_default ?? false)) {
    return a.is_default ? -1 : 1;
  }
  return (a.sort_index ?? Number.MAX_SAFE_INTEGER) - (b.sort_index ?? Number.MAX_SAFE_INTEGER)
    || a.name.localeCompare(b.name);
}

function isMissingObjectError(e: unknown): boolean {
  const err = e as {
    name?: string;
    code?: string;
    status?: number;
    statusCode?: number;
    $metadata?: { httpStatusCode?: number };
    message?: string;
  };
  const status = err.status ?? err.statusCode ?? err.$metadata?.httpStatusCode;
  if (status === 404) return true;
  if (err.name === 'NoSuchKey' || err.code === 'NoSuchKey' || err.code === 'ENOENT') return true;
  return errorMessage(e).toLowerCase().includes('not found');
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
