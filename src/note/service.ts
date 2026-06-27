import { randomBytes } from 'node:crypto';
import type { CloudProvider } from '../cloud/types.js';
import type {
  NoteDetail,
  NoteJson,
  NoteSummary,
  TagCount,
} from './types.js';
import { toLocalTime } from './types.js';
import { parseNote } from './parser.js';

const PREVIEW_LEN = 200;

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
  /** injected for tests */
  now?: () => number;
}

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
  private inflight: Promise<NoteJson[]> | null = null;

  constructor(
    private readonly cloud: CloudProvider,
    private readonly notesDir: string,
    opts: NoteServiceOptions,
  ) {
    this.ttlMs = opts.cacheTtlMs;
    this.now = opts.now ?? Date.now;
  }

 invalidate(): void {
   this.cache = null;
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
      // If we can't read the remote (e.g. it was deleted), there's no conflict to worry about.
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
    const notes: NoteJson[] = [];
    for (const f of files) {
      try {
        const buf = await this.cloud.readNote(f.key);
        const note = parseNote(f.id, buf);
        if (!note.meta.updated_at) {
          if (f.lastModified) note.meta.updated_at = f.lastModified.toISOString();
        }
        notes.push(note);
      } catch (err) {
        process.stderr.write(
          `[warn] skip ${f.key}: ${(err as Error).message}\n`,
        );
      }
    }
    notes.sort((a, b) => b.meta.updated_at.localeCompare(a.meta.updated_at));
    return notes;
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
    return filtered.slice(0, limit).map(toSummary);
  }

  async readById(id: string): Promise<NoteDetail | null> {
    if (!/^[a-f0-9]{20}$/.test(id)) return null;
    const all = await this.fetchAll();
    const note = all.find((n) => n.id === id);
    if (!note) return null;
    return toDetail(note);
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
      ]
        .join('\n')
        .toLowerCase();
      return haystack.includes(q);
    });
    return matched.slice(0, limit).map(toSummary);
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
  }): Promise<{ id: string; title: string | null; updated_at: string }> {
    const now = new Date(this.now()).toISOString();
    const id = this.generateNoteId();
    const note: NoteJson = {
      id,
      ver: 1,
      meta: {
        created_at: now,
        updated_at: now,
        device_id: 'gudong-inbox-cli',
    },
    content: {
     content: params.content,
     title: params.title ?? null,
     tags: mergeTags(params.tags, params.content),
     box: params.box ?? null,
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
  }): Promise<{ id: string; title: string | null; updated_at: string }> {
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

  const updated: NoteJson = {
    ...existing,
    meta: {
      ...existing.meta,
      updated_at: now,
    },
    content: {
      ...existing.content,
      content: params.content !== undefined ? params.content : existing.content.content,
      title: params.title !== undefined ? params.title : existing.content.title,
      tags: finalTags,
      box: params.box !== undefined ? params.box : existing.content.box,
    },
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

  private generateNoteId(): string {
    const existing = this.cache ? new Set(this.cache.notes.map((n) => n.id)) : new Set<string>();
    for (let i = 0; i < 10; i++) {
      const id = randomBytes(10).toString('hex').slice(0, 20);
      if (!existing.has(id)) return id;
    }
    throw new Error('failed to generate unique note id after 10 attempts');
  }
}

function toSummary(n: NoteJson): NoteSummary {
  const content = n.content.content ?? '';
  const preview =
    content.length > PREVIEW_LEN ? `${content.slice(0, PREVIEW_LEN)}...` : content;
  return {
    id: n.id,
    title: n.content.title ?? null,
    updated_at: n.meta.updated_at,
    updated_at_local: toLocalTime(n.meta.updated_at),
    tags: n.content.tags,
    content_preview: preview,
  };
}

function toDetail(n: NoteJson): NoteDetail {
  return {
    id: n.id,
    title: n.content.title ?? null,
    content: n.content.content,
    tags: n.content.tags,
    links: n.content.links,
    assets: n.content.assets.map((a) => ({
      type: a.type,
      path: a.path,
      size: a.size,
      mime_type: a.mime_type,
      cloudUrl: a.cloudUrl,
      storageType: a.storageType,
    })),
    created_at: n.meta.created_at,
    updated_at: n.meta.updated_at,
    created_at_local: toLocalTime(n.meta.created_at),
    updated_at_local: toLocalTime(n.meta.updated_at),
    is_top: n.flags.is_top,
    favorite: n.flags.favorite,
    is_removed: n.flags.is_removed,
  };
}
