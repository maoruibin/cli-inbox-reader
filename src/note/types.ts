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

export interface NoteSummary {
  id: string;
  title: string | null;
  updated_at: string;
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
  is_top: boolean;
  favorite: boolean;
  is_removed: boolean;
}

export interface TagCount {
  tag: string;
  count: number;
}
