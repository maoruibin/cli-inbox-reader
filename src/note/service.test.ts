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
    box_id?: string | null;
    box?: string | null;
  } = {},
): Buffer {
  const content: Record<string, unknown> = {
    content: overrides.content ?? 'hello world',
    title: overrides.title ?? null,
    tags: overrides.tags ?? [],
    links: [],
    assets: [],
  };
  // 只有显式传 box_id 才写入；不传时省略字段（模拟"真的无盒子"的笔记）
  if (overrides.box_id !== undefined) content.box_id = overrides.box_id;
  if (overrides.box !== undefined) content.box = overrides.box;
  return Buffer.from(
    JSON.stringify({
      id,
      ver: 1,
      meta: {
        created_at: '2026-06-01T00:00:00.000Z',
        updated_at: overrides.updated_at ?? '2026-06-02T00:00:00.000Z',
        device_id: 'test',
      },
      content,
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

    it('creates boxes.json and writes only stable box_id for boxed notes', async () => {
      const result = await svc.createNote({ content: 'life note', box: '生活' });
      const manifest = JSON.parse(cloud.store.get('inBox/boxes.json')!.toString('utf-8'));
      const box = manifest.boxes.find((item: { name: string }) => item.name === '生活');
      expect(box.box_id).toMatch(/^box-[a-f0-9]{20}$/);

      const rawNote = JSON.parse(
        cloud.store.get(`inBox/notes/note-${result.id}.json`)!.toString('utf-8'),
      );
      expect(rawNote.content.box_id).toBe(box.box_id);
      expect(rawNote.content.box).toBeUndefined();

      const detail = await svc.readById(result.id);
      expect(detail?.box_id).toBe(box.box_id);
      expect(detail?.box).toBe('生活');
    });

    it('does NOT write box_id when no box is specified (no box-default-inbox)', async () => {
      // sync README 规则：无盒子的根笔记不应写 box_id，也不应制造 box-default-inbox 历史兼容值。
      const result = await svc.createNote({ content: 'plain note without box' });
      const rawNote = JSON.parse(
        cloud.store.get(`inBox/notes/note-${result.id}.json`)!.toString('utf-8'),
      );
      expect(rawNote.content.box_id).toBeUndefined();
      expect(rawNote.content.box).toBeUndefined();
      // 也不应创建 boxes.json
      expect(cloud.store.has('inBox/boxes.json')).toBe(false);
    });

    it('treats box-default-inbox / inBox as no-box (legacy compat values)', async () => {
      // 传入历史兼容值时应按"无盒子"处理，不再制造这些值
      const r1 = await svc.createNote({ content: 'a', boxId: 'box-default-inbox' });
      const raw1 = JSON.parse(
        cloud.store.get(`inBox/notes/note-${r1.id}.json`)!.toString('utf-8'),
      );
      expect(raw1.content.box_id).toBeUndefined();

      const r2 = await svc.createNote({ content: 'b', box: 'inBox' });
      const raw2 = JSON.parse(
        cloud.store.get(`inBox/notes/note-${r2.id}.json`)!.toString('utf-8'),
      );
      expect(raw2.content.box_id).toBeUndefined();
    });

    it('writes meta.created_at from createdAt converted to ISO UTC', async () => {
      const result = await svc.createNote({
        content: 'published note',
        createdAt: '2026-11-01T09:00:00+08:00',
      });
      const rawNote = JSON.parse(
        cloud.store.get(`inBox/notes/note-${result.id}.json`)!.toString('utf-8'),
      );
      expect(rawNote.meta.created_at).toBe('2026-11-01T01:00:00.000Z');
      // updated_at 仍取当前时刻（冲突检测语义不变），不跟随 created_at
      expect(rawNote.meta.updated_at).not.toBe(rawNote.meta.created_at);
    });

    it('rejects an invalid createdAt without writing to cloud', async () => {
      await expect(
        svc.createNote({ content: 'x', createdAt: 'not-a-date' }),
      ).rejects.toThrow(/invalid created_at/);
      // 只有种子笔记一条，失败路径不产生新云端文件
      expect(cloud.store.size).toBe(1);
    });
  });

  describe('boxes', () => {
    it('lists box counts from manifest and notes', async () => {
      // 用全新的 cloud（不带 beforeEach 的 fixture），精确控制笔记数量
      const freshCloud = new MockCloud();
      const boxId = 'box-seed1234567890ab';
      freshCloud.store.set(
        'inBox/boxes.json',
        Buffer.from(
          JSON.stringify({
            ver: 1,
            updated_at: Date.now(),
            boxes: [
              {
                box_id: boxId,
                name: '生活',
                include_in_home: true,
                sort_index: 0,
                is_default: false,
                created_at: Date.now(),
                updated_at: Date.now(),
                deleted_at: null,
              },
            ],
          }),
        ),
      );
      // 一条带盒子的笔记 + 一条无盒子笔记
      freshCloud.store.set(
        `inBox/notes/note-${'d'.repeat(20)}.json`,
        makeNoteJson('d'.repeat(20), { content: 'in box', box_id: boxId }),
      );
      freshCloud.store.set(
        `inBox/notes/note-${'e'.repeat(20)}.json`,
        makeNoteJson('e'.repeat(20), { content: 'no box' }),
      );
      const freshSvc = new NoteService(freshCloud, 'inBox/notes', { cacheTtlMs: 0 });

      const boxes = await freshSvc.listBoxes();
      const byName = new Map(boxes.boxes.map((box) => [box.name, box.count]));
      expect(byName.get('生活')).toBe(1);
      // 无盒子笔记归到默认盒子展示（inBox），仅用于 UI 聚合
      expect(byName.get('inBox')).toBe(1);
    });

    it('keeps legacy content.box names visible when boxes.json does not have the box', async () => {
      const freshCloud = new MockCloud([
        {
          id: 'f'.repeat(20),
          data: makeNoteJson('f'.repeat(20), { content: 'legacy', box: '旧盒子' }),
        },
      ]);
      const freshSvc = new NoteService(freshCloud, 'inBox/notes', { cacheTtlMs: 0 });

      const detail = await freshSvc.readById('f'.repeat(20));
      expect(detail?.box).toBe('旧盒子');
      expect(detail?.box_id).toBeNull();

      const boxes = await freshSvc.listBoxes();
      const legacy = boxes.boxes.find((box) => box.name === '旧盒子');
      expect(legacy?.count).toBe(1);
      expect(legacy?.box_id).toBeNull();
      expect(legacy?.is_legacy).toBe(true);
    });

    it('does NOT write default box into boxes.json when creating a box', async () => {
      await svc.createBox('工作');
      const manifest = JSON.parse(cloud.store.get('inBox/boxes.json')!.toString('utf-8'));
      // boxes.json 不应包含 box-default-inbox（sync README 规则）
      expect(manifest.boxes.find((b: { box_id: string }) => b.box_id === 'box-default-inbox')).toBeUndefined();
      expect(manifest.boxes.find((b: { name: string }) => b.name === '工作')).toBeDefined();
    });

    it('deletes a box by tombstone and turns its notes into no-box', async () => {
      const created = await svc.createBox('生活');
      await svc.createNote({ content: 'life', boxId: created.box.box_id });

      const result = await svc.deleteBox(created.box.box_id);
      expect(result.deleted).toBe(true);
      expect(result.moved_notes).toBe(1);

      const boxes = await svc.listBoxes();
      expect(boxes.boxes.find((box) => box.name === '生活')).toBeUndefined();

      const manifest = JSON.parse(cloud.store.get('inBox/boxes.json')!.toString('utf-8'));
      const tombstone = manifest.boxes.find((item: { box_id: string }) => item.box_id === created.box.box_id);
      expect(tombstone.deleted_at).toBeTypeOf('number');

      // sync README：盒子删除时笔记变为无盒子（不是移到默认盒子）
      let lifeNoteRaw: { content?: { box_id?: string } } | null = null;
      for (const key of cloud.store.keys()) {
        if (!key.startsWith('inBox/notes/note-')) continue;
        const parsed = JSON.parse(cloud.store.get(key)!.toString('utf-8'));
        if (parsed.content?.content === 'life') lifeNoteRaw = parsed;
      }
      expect(lifeNoteRaw).not.toBeNull();
      expect(lifeNoteRaw!.content?.box_id).toBeUndefined();
    });

    it('does not treat a corrupt boxes.json as an empty manifest', async () => {
      cloud.store.set('inBox/boxes.json', Buffer.from('{ bad json', 'utf-8'));

      await expect(svc.createBox('不会覆盖')).rejects.toThrow('failed to read inBox/boxes.json');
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

    it('preserves custom created_at when updating', async () => {
      // create 时用 --created-at 写入的自定义时间，update 后不被覆盖
      const created = await svc.createNote({
        content: 'original',
        createdAt: '2026-11-01T09:00:00+08:00',
      });
      await svc.updateNote({ id: created.id, content: 'edited' });
      const raw = JSON.parse(
        cloud.store.get(`inBox/notes/note-${created.id}.json`)!.toString('utf-8'),
      );
      expect(raw.meta.created_at).toBe('2026-11-01T01:00:00.000Z');
    });

    it('rewrites meta.created_at when createdAt is given', async () => {
      // update 显式传 createdAt → 覆盖为 ISO UTC；updated_at 仍是当前时刻
      await svc.updateNote({
        id: VALID_ID,
        createdAt: '2026-11-01T09:00:00+08:00',
      });
      const raw = JSON.parse(
        cloud.store.get(`inBox/notes/note-${VALID_ID}.json`)!.toString('utf-8'),
      );
      expect(raw.meta.created_at).toBe('2026-11-01T01:00:00.000Z');
      expect(raw.meta.updated_at).not.toBe(raw.meta.created_at);
    });

    it('rejects an invalid createdAt without touching the note', async () => {
      await expect(
        svc.updateNote({ id: VALID_ID, createdAt: 'nope' }),
      ).rejects.toThrow(/invalid created_at/);
      // 失败路径零副作用：笔记内容与时间原样保留
      const raw = JSON.parse(
        cloud.store.get(`inBox/notes/note-${VALID_ID}.json`)!.toString('utf-8'),
      );
      expect(raw.meta.created_at).toBe('2026-06-01T00:00:00.000Z');
      expect(raw.meta.updated_at).toBe('2026-06-02T00:00:00.000Z');
    });

    it('preserves existing box_id when --box is not given', async () => {
      // seed 一条带 box_id 的笔记
      const boxId = 'box-update0123456789';
      cloud.store.set(
        `inBox/notes/note-${VALID_ID}.json`,
        makeNoteJson(VALID_ID, { content: 'original', box_id: boxId }),
      );
      svc = new NoteService(cloud, 'inBox/notes', { cacheTtlMs: 0 });

      await svc.updateNote({ id: VALID_ID, content: 'changed' });

      // 原始 JSON 里的 box_id 应该原样保留
      const raw = JSON.parse(
        cloud.store.get(`inBox/notes/note-${VALID_ID}.json`)!.toString('utf-8'),
      );
      expect(raw.content.box_id).toBe(boxId);
    });

    it('does not synthesize box_id when updating a no-box note without --box', async () => {
      // VALID_ID fixture 没带 box_id；update 后也不应冒出 box-default-inbox
      await svc.updateNote({ id: VALID_ID, content: 'changed' });
      const raw = JSON.parse(
        cloud.store.get(`inBox/notes/note-${VALID_ID}.json`)!.toString('utf-8'),
      );
      expect(raw.content.box_id).toBeUndefined();
    });

    it('preserves legacy content.box when --box is not given', async () => {
      cloud.store.set(
        `inBox/notes/note-${VALID_ID}.json`,
        makeNoteJson(VALID_ID, { content: 'legacy original', box: '旧盒子' }),
      );
      svc = new NoteService(cloud, 'inBox/notes', { cacheTtlMs: 0 });

      await svc.updateNote({ id: VALID_ID, content: 'legacy changed' });

      const raw = JSON.parse(
        cloud.store.get(`inBox/notes/note-${VALID_ID}.json`)!.toString('utf-8'),
      );
      expect(raw.content.box).toBe('旧盒子');
      expect(raw.content.box_id).toBeUndefined();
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
