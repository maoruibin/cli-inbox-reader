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
  box_id?: string | null;
  box?: string | null;
}

export interface NoteFlags {
  is_removed: boolean;
  is_top: boolean;
  favorite: boolean;
}

/**
 * 批注（ver=2: 内联在父笔记 JSON 的 annotations 字段中）
 */
export interface NoteAnnotation {
  id: string;           // note-{短ID}，保留原批注的 noteId
  content: string;
  title?: string | null;
  tags?: string[];
  links?: NoteLink[];   // 批注双向链接（对齐 Android NoteAnnotation.links）
  assets?: NoteAsset[];
  created_at: string;   // ISO 8601 UTC
  updated_at: string;   // ISO 8601 UTC
  is_removed?: boolean;
}

export interface NoteJson {
  id: string;
  ver: number;
  meta: NoteMeta;
  content: NoteContent;
  flags: NoteFlags;
  annotations?: NoteAnnotation[];  // ver=2: 批注内联到父笔记
  parent_id?: string | null;       // ver=1 兼容，ver=2 不再使用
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
  box_id?: string | null;
  box?: string | null;
  content_preview: string;
  annotations_count?: number;
}

export interface NoteAnnotationDetail {
  id: string;
  content: string;
  title?: string | null;
  tags?: string[];
  assets?: Array<
    Pick<NoteAsset, 'type' | 'path' | 'size' | 'mime_type' | 'cloudUrl' | 'storageType'>
  >;
  created_at: string;
  updated_at: string;
  created_at_local: string | null;
  updated_at_local: string | null;
  is_removed?: boolean;
}

export interface NoteDetail {
  id: string;
  title: string | null;
  content: string;
  tags: string[];
  box_id?: string | null;
  box?: string | null;
  links: NoteLink[];
  assets: Array<
    Pick<NoteAsset, 'type' | 'path' | 'size' | 'mime_type' | 'cloudUrl' | 'storageType'>
  >;
  annotations?: NoteAnnotationDetail[];
  annotations_count?: number;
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

export interface BoxMeta {
  box_id: string;
  name: string;
  include_in_home: boolean;
  sort_index?: number | null;
  is_default?: boolean;
  created_at?: number | null;
  updated_at?: number | null;
  deleted_at?: number | null;
}

export interface BoxesManifest {
  ver: number;
  updated_at: number;
  boxes: BoxMeta[];
}

export interface BoxSummary extends Omit<BoxMeta, 'box_id'> {
  box_id: string | null;
  count: number;
  /** Legacy notes may only have content.box without a synced boxes.json entry. */
  is_legacy?: boolean;
}
