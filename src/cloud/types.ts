export interface NoteFile {
  id: string;
  key: string;
  lastModified?: Date;
  size?: number;
  etag?: string;
}

export interface CloudProvider {
  readonly type: 's3' | 'webdav';
  listNotes(notesDir: string): Promise<NoteFile[]>;
  readNote(key: string): Promise<Buffer>;
  writeNote(key: string, data: Buffer): Promise<void>;
}
