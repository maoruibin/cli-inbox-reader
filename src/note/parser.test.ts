import { describe, it, expect } from 'vitest';
import { parseNote } from './parser.js';

const VALID_ID = 'b10a4576df11401c8673';

function makeNoteJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: VALID_ID,
    ver: 1,
    meta: {
      created_at: '2026-06-01T00:00:00.000Z',
      updated_at: '2026-06-02T00:00:00.000Z',
      device_id: 'test-device',
    },
    content: {
      content: 'hello world',
      title: 'Test Note',
      tags: ['idea', 'work'],
      links: [{ text: 'ref', targetId: 'a'.repeat(20) }],
      assets: [
        {
          type: 'image',
          path: '/img/photo.jpg',
          storageType: 's3',
          mime_type: 'image/jpeg',
          size: 1024,
        },
      ],
    },
    flags: {
      is_removed: false,
      is_top: true,
      favorite: false,
    },
    ...overrides,
  });
}

describe('parseNote', () => {
  it('parses a valid note JSON', () => {
    const note = parseNote(VALID_ID, makeNoteJson());
    expect(note.id).toBe(VALID_ID);
    expect(note.ver).toBe(1);
    expect(note.meta.created_at).toBe('2026-06-01T00:00:00.000Z');
    expect(note.meta.updated_at).toBe('2026-06-02T00:00:00.000Z');
    expect(note.content.content).toBe('hello world');
    expect(note.content.title).toBe('Test Note');
    expect(note.content.tags).toEqual(['idea', 'work']);
    expect(note.flags.is_top).toBe(true);
    expect(note.flags.is_removed).toBe(false);
  });

  it('handles content as an array (legacy format)', () => {
    const json = makeNoteJson({
      content: { content: ['line1', 'line2'], tags: [] },
    });
    const note = parseNote(VALID_ID, json);
    expect(note.content.content).toBe('');
  });

  it('handles null title', () => {
    const json = makeNoteJson({
      content: { content: 'test', title: null, tags: [], links: [], assets: [] },
    });
    const note = parseNote(VALID_ID, json);
    expect(note.content.title).toBeNull();
  });

  it('filters out invalid links (bad targetId)', () => {
    const json = makeNoteJson({
      content: {
        content: 'test',
        tags: [],
        links: [
          { text: 'good', targetId: 'a'.repeat(20) },
          { text: 'bad', targetId: 'short' },
        ],
        assets: [],
      },
    });
    const note = parseNote(VALID_ID, json);
    expect(note.content.links).toHaveLength(1);
    expect(note.content.links[0].targetId).toBe('a'.repeat(20));
  });

  it('filters out invalid assets (missing path)', () => {
    const json = makeNoteJson({
      content: {
        content: 'test',
        tags: [],
        links: [],
        assets: [
          { type: 'image', path: '/ok.jpg', storageType: 'local', mime_type: '', size: 0 },
          { type: 'image', path: '', storageType: 'local', mime_type: '', size: 0 },
        ],
      },
    });
    const note = parseNote(VALID_ID, json);
    expect(note.content.assets).toHaveLength(1);
  });

  it('defaults flags to false when missing', () => {
    const json = makeNoteJson({ flags: {} });
    const note = parseNote(VALID_ID, json);
    expect(note.flags.is_removed).toBe(false);
    expect(note.flags.is_top).toBe(false);
    expect(note.flags.favorite).toBe(false);
  });

  it('handles parent_id', () => {
    const json = makeNoteJson({ parent_id: 'b'.repeat(20) });
    const note = parseNote(VALID_ID, json);
    expect(note.parent_id).toBe('b'.repeat(20));
  });

  it('rejects invalid parent_id (non-hex)', () => {
    const json = makeNoteJson({ parent_id: 'invalid' });
    const note = parseNote(VALID_ID, json);
    expect(note.parent_id).toBeNull();
  });

  it('accepts Buffer input', () => {
    const json = makeNoteJson();
    const note = parseNote(VALID_ID, Buffer.from(json, 'utf-8'));
    expect(note.id).toBe(VALID_ID);
  });

  it('parses ver=2 annotations', () => {
    const json = makeNoteJson({
      ver: 2,
      annotations: [
        {
          id: 'c'.repeat(20),
          content: 'first annotation',
          title: 'Annotation Title',
          tags: ['review'],
          assets: [],
          created_at: '2026-06-02T10:00:00.000Z',
          updated_at: '2026-06-02T10:00:00.000Z',
          is_removed: false,
        },
        {
          id: 'd'.repeat(20),
          content: 'second annotation',
          created_at: '2026-06-02T11:00:00.000Z',
          updated_at: '2026-06-02T11:00:00.000Z',
        },
      ],
    });
    const note = parseNote(VALID_ID, json);
    const annotations = note.annotations ?? [];
    expect(note.ver).toBe(2);
    expect(annotations).toHaveLength(2);
    expect(annotations[0].id).toBe('c'.repeat(20));
    expect(annotations[0].content).toBe('first annotation');
    expect(annotations[0].title).toBe('Annotation Title');
    expect(annotations[0].tags).toEqual(['review']);
    expect(annotations[0].is_removed).toBe(false);
    expect(annotations[1].content).toBe('second annotation');
  });

  it('handles missing annotations field (ver=1)', () => {
    const json = makeNoteJson({ ver: 1 });
    const note = parseNote(VALID_ID, json);
    expect(note.annotations).toEqual([]);
  });

  it('falls back gracefully for unknown asset/storage types', () => {
    const json = makeNoteJson({
      content: {
        content: 'test',
        tags: [],
        links: [],
        assets: [
          {
            type: 'mystery',
            path: '/x.dat',
            storageType: 'unknown_storage',
            mime_type: '',
            size: 0,
          },
        ],
      },
    });
    const note = parseNote(VALID_ID, json);
    expect(note.content.assets).toHaveLength(0);
  });
});
