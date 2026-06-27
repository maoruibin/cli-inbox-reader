export type AssetType = 'image' | 'video' | 'audio' | 'attachment';
export type AssetStorageType =
  | 'local'
  | 'webdav'
  | 's3'
  | 'minio'
  | 'aliyun'
  | 'tencent'
  | 'generic';

export interface NoteLink {
  text?: string | null;
  targetId: string;
}

export interface NoteAsset {
  type: AssetType;
  path: string;
  storageType: AssetStorageType;
  cloudUrl?: string | null;
  mime_type: string;
  size: number;
  width?: number | null;
  height?: number | null;
  duration?: number | null;
}

export interface NoteMeta {
  created_at: string;
  updated_at: string;
  device_id: string;
}

export interface NoteContent {
  content: string;
  title?: string | null;
  tags: string[];
  links: NoteLink[];
  assets: NoteAsset[];
  box?: string | null;
}

export interface NoteFlags {
  is_removed: boolean;
  is_top: boolean;
  favorite: boolean;
}

export interface NoteJson {
  id: string;
  ver: number;
  meta: NoteMeta;
  content: NoteContent;
  flags: NoteFlags;
  parent_id?: string | null;
}

/** Format a UTC ISO string into a human-readable local time (Asia/Shanghai, UTC+8). */
export function toLocalTime(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const dt = new Date(ms + 8 * 3600 * 1000); // shift to UTC+8
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  const h = String(dt.getUTCHours()).padStart(2, '0');
  const min = String(dt.getUTCMinutes()).padStart(2, '0');
  return `${y}-${m}-${d} ${h}:${min}`;
}

export interface NoteSummary {
  id: string;
  title: string | null;
  updated_at: string;
  updated_at_local: string | null;
  tags: string[];
  content_preview: string;
}

export interface NoteDetail {
  id: string;
  title: string | null;
  content: string;
  tags: string[];
  links: NoteLink[];
  assets: Array<
    Pick<NoteAsset, 'type' | 'path' | 'size' | 'mime_type' | 'cloudUrl' | 'storageType'>
  >;
  created_at: string;
  updated_at: string;
  created_at_local: string | null;
  updated_at_local: string | null;
  is_top: boolean;
  favorite: boolean;
  is_removed: boolean;
}

export interface TagCount {
  tag: string;
  count: number;
}
