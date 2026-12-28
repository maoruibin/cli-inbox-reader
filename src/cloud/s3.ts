import {
  S3Client,
  ListObjectsV2Command,
  GetObjectCommand,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import type { CloudProvider, NoteFile } from './types.js';

export interface S3ProviderConfig {
  endpoint: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  region: string;
  forcePathStyle?: boolean;
}

const NOTE_ID_PATTERN = /note-([a-f0-9]{20})\.json$/;

export class S3Provider implements CloudProvider {
  readonly type = 's3' as const;
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(cfg: S3ProviderConfig) {
    this.bucket = cfg.bucket;
    this.client = new S3Client({
      endpoint: cfg.endpoint,
      region: cfg.region,
      credentials: {
        accessKeyId: cfg.accessKey,
        secretAccessKey: cfg.secretKey,
      },
      forcePathStyle: cfg.forcePathStyle ?? false,
    });
  }

  async listNotes(notesDir: string): Promise<NoteFile[]> {
    const prefix = notesDir.endsWith('/') ? notesDir : `${notesDir}/`;
    const out: NoteFile[] = [];
    let token: string | undefined;
    do {
      const res = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          ContinuationToken: token,
        }),
      );
      for (const obj of res.Contents ?? []) {
        if (!obj.Key) continue;
        const m = obj.Key.match(NOTE_ID_PATTERN);
        if (!m) continue;
        out.push({
          id: m[1],
          key: obj.Key,
          lastModified: obj.LastModified,
          size: obj.Size,
          etag: obj.ETag,
        });
      }
      token = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (token);
    return out;
  }

  async readNote(key: string): Promise<Buffer> {
    const res = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    if (!res.Body) {
      throw new Error(`empty body for s3://${this.bucket}/${key}`);
    }
    const bytes = await (res.Body as { transformToByteArray: () => Promise<Uint8Array> }).transformToByteArray();
    return Buffer.from(bytes);
  }

  async writeNote(key: string, data: Buffer): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: data,
        ContentType: 'application/json',
      }),
    );
  }
}
