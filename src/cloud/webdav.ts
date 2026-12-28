import { createClient } from 'webdav';
import type { CloudProvider, NoteFile } from './types.js';

export interface WebdavProviderConfig {
  url: string;
  username: string;
  password: string;
}

const NOTE_ID_PATTERN = /note-([a-f0-9]{20})\.json$/;

interface WebdavFileItem {
  filename: string;
  basename: string;
  lastmod?: string;
  size?: number;
  etag?: string;
}

export class WebdavProvider implements CloudProvider {
  readonly type = 'webdav' as const;
  private readonly client: ReturnType<typeof createClient>;

  constructor(cfg: WebdavProviderConfig) {
    this.client = createClient(cfg.url, {
      username: cfg.username,
      password: cfg.password,
    });
  }

  async listNotes(notesDir: string): Promise<NoteFile[]> {
    const dir = notesDir.startsWith('/') ? notesDir : `/${notesDir}`;
    const contents = (await this.client.getDirectoryContents(dir, {
      glob: 'note-*.json',
    })) as WebdavFileItem[];
    const out: NoteFile[] = [];
    for (const item of contents) {
      const m = item.basename.match(NOTE_ID_PATTERN);
      if (!m) continue;
      out.push({
        id: m[1],
        key: item.filename,
        lastModified: item.lastmod ? new Date(item.lastmod) : undefined,
        size: item.size,
        etag: item.etag,
      });
    }
    return out;
  }

  async readNote(key: string): Promise<Buffer> {
    const buf = await this.client.getFileContents(key, { format: 'binary' });
    return Buffer.isBuffer(buf) ? buf : Buffer.from(buf as ArrayBuffer);
  }

  async writeNote(key: string, data: Buffer): Promise<void> {
    await this.client.putFileContents(key, data, { overwrite: true });
  }
}
