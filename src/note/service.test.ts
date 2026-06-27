import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { CloudProvider, NoteFile } from '../cloud/types.js';
import { NoteService, ConflictError, extractTagsFromContent } from './service.js';

const VALID_ID = 'b10a4576df11401c8673';

function makeNoteJson(
  id: string,
  overrides: {
    content?: string;
    title?: string | null;
    tags?: string[];
    updated_at?: string;
    is_removed?: boolean;
    parent_id?: string | null;
  } = {},
): Buffer {
  return Buffer.from(
    JSON.stringify({
      id,
      ver: 1,
      meta: {
        created_at: '2026-06-01T00:00:00.000Z',
        updated_at: overrides.updated_at ?? '2026-06-02T00:00:00.000Z',
        device_id: 'test',
      },
      content: {
        content: overrides.content ?? 'hello world',
        title: overrides.title ?? null,
        tags: overrides.tags ?? [],
        links: [],
        assets: [],
      },
      flags: {
        is_removed: overrides.is_removed ?? false,
        is_top: false,
        favorite: false,
      },
      parent_id: overrides.parent_id ?? null,
    }),
  );
}

function makeNoteFile(id: string): NoteFile {
  return { id, key: `inBox/notes/note-${id}.json` };
}

/**
 * In-memory mock cloud provider for testing.
 * Stores notes in a Map and simulates read/write/list operations.
 */
class MockCloud implements CloudProvider {
  readonly type = 's3' as const;
  store = new Map<string, Buffer>();

  constructor(notes: Array<{ id: string; data: Buffer }> = []) {
    for (const n of notes) {
      this.store.set(`inBox/notes/note-${n.id}.json`, n.data);
    }
  }

  async listNotes(notesDir: string): Promise<NoteFile[]> {
    const prefix = `${notesDir}/`;
    const out: NoteFile[] = [];
    for (const key of this.store.keys()) {
      if (!key.startsWith(prefix)) continue;
      const m = key.match(/note-([a-f0-9]{20})\.json$/);
      if (m) out.push({ id: m[1], key });
    }
    return out;
  }

  async readNote(key: string): Promise<Buffer> {
    const buf = this.store.get(key);
    if (!buf) throw new Error(`not found: ${key}`);
    return buf;
  }

  async writeNote(key: string, data: Buffer): Promise<void> {
    this.store.set(key, data);
  }
}

describe('extractTagsFromContent', () => {
  it('extracts simple tags', () => {
    expect(extractTagsFromContent('hello #idea world')).toEqual(['idea']);
  });

  it('extracts hierarchical tags', () => {
    expect(extractTagsFromContent('#work/project/alpha')).toEqual([
      'work/project/alpha',
    ]);
  });

  it('extracts Chinese tags', () => {
    expect(extractTagsFromContent('#标签 测试')).toEqual(['标签']);
  });

  it('deduplicates tags', () => {
    expect(
      extractTagsFromContent('#idea #idea #work'),
    ).toEqual(['idea', 'work']);
  });

  it('does not match email @ or plain hash', () => {
    expect(extractTagsFromContent('test@example.com #')).toEqual([]);
  });
});

describe('NoteService', () => {
  let cloud: MockCloud;
  let svc: NoteService;

  beforeEach(() => {
    cloud = new MockCloud([
      { id: VALID_ID, data: makeNoteJson(VALID_ID, { tags: ['old'] }) },
    ]);
    svc = new NoteService(cloud, 'inBox/notes', { cacheTtlMs: 0 });
  });

  describe('listRecent', () => {
    it('returns non-removed notes sorted by updated_at desc', async () => {
      cloud = new MockCloud([
        {
          id: 'a'.repeat(20),
          data: makeNoteJson('a'.repeat(20), { updated_at: '2026-06-01T00:00:00.000Z' }),
        },
        {
          id: 'b'.repeat(20),
          data: makeNoteJson('b'.repeat(20), { updated_at: '2026-06-03T00:00:00.000Z' }),
        },
        {
          id: 'c'.repeat(20),
          data: makeNoteJson('c'.repeat(20), { updated_at: '2026-06-02T00:00:00.000Z' }),
        },
      ]);
      svc = new NoteService(cloud, 'inBox/notes', { cacheTtlMs: 0 });
      const notes = await svc.listRecent({ limit: 10 });
      expect(notes).toHaveLength(3);
      expect(notes[0].id).toBe('b'.repeat(20));
      expect(notes[1].id).toBe('c'.repeat(20));
      expect(notes[2].id).toBe('a'.repeat(20));
    });

    it('excludes removed notes', async () => {
      cloud = new MockCloud([
        { id: 'a'.repeat(20), data: makeNoteJson('a'.repeat(20), { is_removed: false }) },
        { id: 'b'.repeat(20), data: makeNoteJson('b'.repeat(20), { is_removed: true }) },
      ]);
      svc = new NoteService(cloud, 'inBox/notes', { cacheTtlMs: 0 });
      const notes = await svc.listRecent({});
      expect(notes).toHaveLength(1);
      expect(notes[0].id).toBe('a'.repeat(20));
    });
  });

  describe('search', () => {
    it('matches in content', async () => {
      cloud = new MockCloud([
        { id: 'a'.repeat(20), data: makeNoteJson('a'.repeat(20), { content: 'Flutter tips' }) },
        { id: 'b'.repeat(20), data: makeNoteJson('b'.repeat(20), { content: 'nothing here' }) },
      ]);
      svc = new NoteService(cloud, 'inBox/notes', { cacheTtlMs: 0 });
      const notes = await svc.search('flutter');
      expect(notes).toHaveLength(1);
      expect(notes[0].id).toBe('a'.repeat(20));
    });
  });

  describe('listTags', () => {
    it('counts tags across all non-removed notes', async () => {
      cloud = new MockCloud([
        { id: 'a'.repeat(20), data: makeNoteJson('a'.repeat(20), { tags: ['work', 'idea'] }) },
        { id: 'b'.repeat(20), data: makeNoteJson('b'.repeat(20), { tags: ['idea', 'work'] }) },
        { id: 'c'.repeat(20), data: makeNoteJson('c'.repeat(20), { tags: ['idea'], is_removed: true }) },
      ]);
      svc = new NoteService(cloud, 'inBox/notes', { cacheTtlMs: 0 });
      const tags = await svc.listTags();
      const tagMap = new Map(tags.map((t) => [t.tag, t.count]));
      expect(tagMap.get('idea')).toBe(2); // c is removed
      expect(tagMap.get('work')).toBe(2);
    });
  });

  describe('createNote', () => {
    it('creates a note with merged tags from content', async () => {
      const result = await svc.createNote({
        content: 'hello #flutter world',
        tags: ['explicit'],
      });
      // Read it back
      const note = await svc.readById(result.id);
      expect(note).not.toBeNull();
      expect(note!.tags).toContain('explicit');
      expect(note!.tags).toContain('flutter');
    });

    it('generates a 20-hex-char id', async () => {
      const result = await svc.createNote({ content: 'test' });
      expect(result.id).toMatch(/^[a-f0-9]{20}$/);
    });
  });

  describe('updateNote', () => {
    it('updates content and preserves existing tags when --tag not given', async () => {
      await svc.updateNote({
        id: VALID_ID,
        content: 'updated #newtag content',
      });
      const note = await svc.readById(VALID_ID);
      expect(note!.content).toBe('updated #newtag content');
      // Without explicit --tag, existing tags are preserved (#newtag is NOT auto-added)
      expect(note!.tags).toEqual(['old']);
    });

    it('merges explicit tags with content-extracted tags when --tag given', async () => {
      await svc.updateNote({
        id: VALID_ID,
        content: 'updated #newtag content',
        tags: ['explicit'],
      });
      const note = await svc.readById(VALID_ID);
      expect(note!.tags).toContain('explicit');
      expect(note!.tags).toContain('newtag');
    });

    it('preserves fields that are not provided', async () => {
      await svc.updateNote({ id: VALID_ID, title: 'New Title' });
      const note = await svc.readById(VALID_ID);
      expect(note!.title).toBe('New Title');
      expect(note!.content).toBe('hello world');
    });

    it('throws ConflictError when remote is newer', async () => {
      // Use a service with cache enabled, so fetchAll returns the old cached version.
      // We then modify the cloud store behind its back to simulate a remote write.
      const cachedSvc = new NoteService(cloud, 'inBox/notes', { cacheTtlMs: 60_000 });
      await cachedSvc.fetchAll(); // prime cache with old data

      const newerJson = makeNoteJson(VALID_ID, {
        updated_at: '2026-06-10T00:00:00.000Z',
        content: 'remote change',
      });
      cloud.store.set(`inBox/notes/note-${VALID_ID}.json`, newerJson);

      await expect(
        cachedSvc.updateNote({ id: VALID_ID, content: 'local change' }),
      ).rejects.toThrow(ConflictError);
    });

    it('succeeds when remote is same or older', async () => {
      // Remote updated_at is same as cached — should be fine
      await svc.updateNote({ id: VALID_ID, content: 'safe update' });
      const note = await svc.readById(VALID_ID);
      expect(note!.content).toBe('safe update');
    });
  });

  describe('deleteNote', () => {
    it('soft-deletes without clearing content', async () => {
      await svc.deleteNote(VALID_ID);
      const note = await svc.readById(VALID_ID);
      expect(note!.is_removed).toBe(true);
      expect(note!.content).toBe('hello world'); // content preserved
    });

    it('is idempotent for already-removed notes', async () => {
      await svc.deleteNote(VALID_ID);
      const result = await svc.deleteNote(VALID_ID);
      expect(result.deleted).toBe(false);
    });

    it('throws ConflictError when remote is newer', async () => {
      const cachedSvc2 = new NoteService(cloud, 'inBox/notes', { cacheTtlMs: 60_000 });
      await cachedSvc2.fetchAll(); // prime cache with old data

      cloud.store.set(
        `inBox/notes/note-${VALID_ID}.json`,
        makeNoteJson(VALID_ID, {
          updated_at: '2026-06-10T00:00:00.000Z',
          content: 'remote change',
        }),
      );
     await expect(cachedSvc2.deleteNote(VALID_ID)).rejects.toThrow(ConflictError);
   });
 });

  describe('cache stays sorted after writes', () => {
    it('createNote puts the new note at the front of cache', async () => {
      const cachedSvc = new NoteService(cloud, 'inBox/notes', { cacheTtlMs: 60_000 });
      await cachedSvc.fetchAll();

      const result = await cachedSvc.createNote({ content: 'fresh note' });

      // listRecent with limit 1 must return the freshly created note
      const recent = await cachedSvc.listRecent({ limit: 1 });
      expect(recent).toHaveLength(1);
      expect(recent[0].id).toBe(result.id);
    });

    it('updateNote moves the updated note to the front of cache', async () => {
      cloud = new MockCloud([
        { id: 'a'.repeat(20), data: makeNoteJson('a'.repeat(20), { updated_at: '2026-06-01T00:00:00.000Z' }) },
        { id: 'b'.repeat(20), data: makeNoteJson('b'.repeat(20), { updated_at: '2026-06-03T00:00:00.000Z' }) },
      ]);
      const cachedSvc = new NoteService(cloud, 'inBox/notes', { cacheTtlMs: 60_000 });
      await cachedSvc.fetchAll();

      await cachedSvc.updateNote({ id: 'a'.repeat(20), content: 'updated' });

      const recent = await cachedSvc.listRecent({ limit: 1 });
      expect(recent[0].id).toBe('a'.repeat(20));
    });

    it('deleteNote moves the soft-deleted note to the front of cache', async () => {
      cloud = new MockCloud([
        { id: 'a'.repeat(20), data: makeNoteJson('a'.repeat(20), { updated_at: '2026-06-01T00:00:00.000Z' }) },
        { id: 'b'.repeat(20), data: makeNoteJson('b'.repeat(20), { updated_at: '2026-06-03T00:00:00.000Z' }) },
      ]);
      const cachedSvc = new NoteService(cloud, 'inBox/notes', { cacheTtlMs: 60_000 });
      await cachedSvc.fetchAll();

      await cachedSvc.deleteNote('a'.repeat(20));

      // Soft-deleted note is at front of cache array
      const allCached = await cachedSvc.fetchAll();
      expect(allCached[0].id).toBe('a'.repeat(20));
      expect(allCached[0].flags.is_removed).toBe(true);
    });
  });
});
