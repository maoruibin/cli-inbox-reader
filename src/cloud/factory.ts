import type { CloudProvider } from './types.js';
import { S3Provider } from './s3.js';
import { WebdavProvider } from './webdav.js';
import type { ParsedConfig } from '../config.js';

export function createCloudProvider(cfg: ParsedConfig): CloudProvider {
  if (cfg.cloudType === 's3' && cfg.s3) {
    return new S3Provider({
      endpoint: cfg.s3.endpoint,
      bucket: cfg.s3.bucket,
      accessKey: cfg.s3.accessKey,
      secretKey: cfg.s3.secretKey,
      region: cfg.s3.region,
      forcePathStyle: cfg.s3.forcePathStyle,
    });
  }
  if (cfg.cloudType === 'webdav' && cfg.webdav) {
    return new WebdavProvider({
      url: cfg.webdav.url,
      username: cfg.webdav.username,
      password: cfg.webdav.password,
    });
  }
  throw new Error(`unsupported cloud type or missing config: ${cfg.cloudType}`);
}

export function notesDirFor(workDir: string, type: 's3' | 'webdav'): string {
  const trimmed = workDir.replace(/^\/+|\/+$/g, '');
  return type === 'webdav' ? `/${trimmed}/notes` : `${trimmed}/notes`;
}
