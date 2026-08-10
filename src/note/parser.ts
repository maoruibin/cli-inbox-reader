import type {
  NoteAsset,
  NoteContent,
  NoteFlags,
  NoteJson,
  NoteLink,
  NoteMeta,
  NoteAnnotation,
  AssetType,
  AssetStorageType,
} from './types.js';

const ASSET_TYPES: AssetType[] = ['image', 'video', 'audio', 'attachment'];
const STORAGE_TYPES: AssetStorageType[] = [
  'local',
  'webdav',
  's3',
  'minio',
  'aliyun',
  'tencent',
  'generic',
];

function str(x: unknown, fallback = ''): string {
  return typeof x === 'string' ? x : fallback;
}

function strOrNull(x: unknown): string | null {
  return typeof x === 'string' ? x : null;
}

function num(x: unknown, fallback = 0): number {
  return typeof x === 'number' && Number.isFinite(x) ? x : fallback;
}

function numOrNull(x: unknown): number | null {
  return typeof x === 'number' && Number.isFinite(x) ? x : null;
}

function bool(x: unknown, fallback = false): boolean {
  return typeof x === 'boolean' ? x : fallback;
}

function asStringArray(x: unknown): string[] {
  return Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : [];
}

function parseLink(raw: unknown): NoteLink | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  const targetId = str(obj.targetId);
  if (!/^[a-f0-9]{20}$/.test(targetId)) return null;
  return {
    text: typeof obj.text === 'string' || obj.text === null ? obj.text : null,
    targetId,
  };
}

function parseAsset(raw: unknown): NoteAsset | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  const type = str(obj.type);
  const path = str(obj.path);
  if (!ASSET_TYPES.includes(type as AssetType)) return null;
  if (!path) return null;
  const storageRaw = str(obj.storageType, 'local');
  const storageType: AssetStorageType = STORAGE_TYPES.includes(
    storageRaw as AssetStorageType,
  )
    ? (storageRaw as AssetStorageType)
    : 'local';
  return {
    type: type as AssetType,
    path,
    storageType,
    cloudUrl: strOrNull(obj.cloudUrl),
    mime_type: str(obj.mime_type),
    size: num(obj.size, 0),
    width: numOrNull(obj.width),
    height: numOrNull(obj.height),
    duration: numOrNull(obj.duration),
  };
}

export function parseNote(id: string, raw: Buffer | string): NoteJson {
  const text = typeof raw === 'string' ? raw : raw.toString('utf-8');
  const d = JSON.parse(text) as Record<string, unknown>;
  const metaSrc = (d.meta ?? {}) as Record<string, unknown>;
  const contentSrc = (d.content ?? {}) as Record<string, unknown>;
  const flagsSrc = (d.flags ?? {}) as Record<string, unknown>;

  const meta: NoteMeta = {
    created_at: str(metaSrc.created_at),
    updated_at: str(metaSrc.updated_at),
    device_id: str(metaSrc.device_id),
  };

  const links = Array.isArray(contentSrc.links)
    ? (contentSrc.links.map(parseLink).filter((l): l is NoteLink => l !== null) as NoteLink[])
    : [];
  const assets = Array.isArray(contentSrc.assets)
    ? (contentSrc.assets.map(parseAsset).filter((a): a is NoteAsset => a !== null) as NoteAsset[])
    : [];

  const content: NoteContent = {
    content: str(contentSrc.content),
    title: strOrNull(contentSrc.title),
    tags: asStringArray(contentSrc.tags),
    links,
    assets,
    box_id: strOrNull(contentSrc.box_id),
    box: strOrNull(contentSrc.box),
  };

  const flags: NoteFlags = {
    is_removed: bool(flagsSrc.is_removed, false),
    is_top: bool(flagsSrc.is_top, false),
    favorite: bool(flagsSrc.favorite, false),
  };

  const parentIdRaw = d.parent_id;
  const parent_id =
    typeof parentIdRaw === 'string' && /^[a-f0-9]{20}$/.test(parentIdRaw)
      ? parentIdRaw
      : null;

  // ver=2: 解析 annotations 字段
  const annotationsRaw = Array.isArray(d.annotations) ? d.annotations : [];
  const annotations: NoteAnnotation[] = annotationsRaw
    .map((raw: unknown) => parseAnnotation(raw))
    .filter((a: NoteAnnotation | null): a is NoteAnnotation => a !== null);

  return {
    id,
    ver: num(d.ver, 1),
    meta,
    content,
    flags,
    annotations,
    parent_id,
  };
}

function parseAnnotation(raw: unknown): NoteAnnotation | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  const id = str(obj.id);
  if (!id) return null;

  const assets = Array.isArray(obj.assets)
    ? (obj.assets.map(parseAsset).filter((a): a is NoteAsset => a !== null) as NoteAsset[])
    : [];

  const links = Array.isArray(obj.links)
    ? (obj.links.map(parseLink).filter((l): l is NoteLink => l !== null) as NoteLink[])
    : [];

  return {
    id,
    content: str(obj.content),
    title: strOrNull(obj.title),
    tags: asStringArray(obj.tags),
    links,
    assets,
    created_at: str(obj.created_at),
    updated_at: str(obj.updated_at),
    is_removed: bool(obj.is_removed, false),
  };
}
