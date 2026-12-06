import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  NotFound,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/*
 * The private media bucket (the `s3` integration's BUCKET_NAME/BUCKET_REGION), behind the few
 * few calls the media code uses. Without a bucket (local dev, tests) objects live in
 * memory, and uploads go through /api/uploads instead of a presigned URL.
 */

export interface StoredObject {
  key: string;
  size: number;
  etag: string;
  uploaded: Date;
  contentType: string | undefined;
  metadata: Record<string, string>;
}

export interface StoredBody extends StoredObject {
  body: ReadableStream<Uint8Array>;
  bytes(): Promise<Uint8Array>;
}

export interface PutOptions {
  contentType?: string;
  metadata?: Record<string, string>;
  /** Write only if no object has this key yet. Returns null when one does. */
  ifNoneMatch?: boolean;
}

export interface ListPage {
  objects: StoredObject[];
  cursor: string | undefined;
}

export interface MediaStore {
  readonly presigns: boolean;
  head(key: string): Promise<StoredObject | null>;
  get(key: string): Promise<StoredBody | null>;
  put(key: string, body: Uint8Array, options?: PutOptions): Promise<StoredObject | null>;
  delete(keys: string | string[]): Promise<void>;
  list(prefix: string, cursor?: string): Promise<ListPage>;
  /** A URL the browser can PUT exactly this object to, until it expires. */
  presignPut(key: string, contentType: string, size: number, expiresIn: number): Promise<string>;
}

function isMissing(error: unknown) {
  return (
    error instanceof NoSuchKey ||
    error instanceof NotFound ||
    (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404)
  );
}

export function s3Store(bucket: string, region: string): MediaStore {
  const s3 = new S3Client({ region });
  return {
    presigns: true,
    async head(key) {
      try {
        const head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return {
          key,
          size: head.ContentLength ?? 0,
          etag: head.ETag ?? "",
          uploaded: head.LastModified ?? new Date(0),
          contentType: head.ContentType,
          metadata: head.Metadata ?? {},
        };
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    async get(key) {
      try {
        const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        const body = object.Body!;
        return {
          key,
          size: object.ContentLength ?? 0,
          etag: object.ETag ?? "",
          uploaded: object.LastModified ?? new Date(0),
          contentType: object.ContentType,
          metadata: object.Metadata ?? {},
          // The SDK body can be consumed once, one way: read it only when asked.
          get body() {
            return body.transformToWebStream() as ReadableStream<Uint8Array>;
          },
          bytes: () => body.transformToByteArray(),
        };
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    async put(key, body, options = {}) {
      try {
        const result = await s3.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: body,
            ContentType: options.contentType,
            Metadata: options.metadata,
            IfNoneMatch: options.ifNoneMatch ? "*" : undefined,
          }),
        );
        return {
          key,
          size: body.byteLength,
          etag: result.ETag ?? "",
          uploaded: new Date(),
          contentType: options.contentType,
          metadata: options.metadata ?? {},
        };
      } catch (error) {
        if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 412) {
          return null;
        }
        throw error;
      }
    },
    async delete(keys) {
      const list = typeof keys === "string" ? [keys] : keys;
      if (list.length === 1) {
        await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: list[0] }));
        return;
      }
      for (let i = 0; i < list.length; i += 1000) {
        await s3.send(
          new DeleteObjectsCommand({
            Bucket: bucket,
            Delete: { Objects: list.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true },
          }),
        );
      }
    },
    async list(prefix, cursor) {
      const page = await s3.send(
        new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: cursor }),
      );
      return {
        objects: (page.Contents ?? []).map((item) => ({
          key: item.Key!,
          size: item.Size ?? 0,
          etag: item.ETag ?? "",
          uploaded: item.LastModified ?? new Date(0),
          contentType: undefined,
          metadata: {},
        })),
        cursor: page.IsTruncated ? page.NextContinuationToken : undefined,
      };
    },
    presignPut(key, contentType, size, expiresIn) {
      return getSignedUrl(
        s3,
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          ContentType: contentType,
          ContentLength: size,
        }),
        { expiresIn, signableHeaders: new Set(["content-type", "content-length"]) },
      );
    },
  };
}

/** In-process stand-in for local dev and tests. */
export function memoryStore(): MediaStore {
  const objects = new Map<string, StoredObject & { data: Uint8Array }>();
  const describe = ({ data: _data, ...object }: StoredObject & { data: Uint8Array }) => object;
  return {
    presigns: false,
    async head(key) {
      const object = objects.get(key);
      return object ? describe(object) : null;
    },
    async get(key) {
      const object = objects.get(key);
      if (!object) return null;
      return {
        ...describe(object),
        body: new Blob([object.data as Uint8Array<ArrayBuffer>]).stream(),
        bytes: async () => object.data.slice(),
      };
    },
    async put(key, body, options = {}) {
      if (options.ifNoneMatch && objects.has(key)) return null;
      const object = {
        key,
        size: body.byteLength,
        etag: `"${crypto.randomUUID()}"`,
        uploaded: new Date(),
        contentType: options.contentType,
        metadata: options.metadata ?? {},
        data: body.slice(),
      };
      objects.set(key, object);
      return describe(object);
    },
    async delete(keys) {
      for (const key of typeof keys === "string" ? [keys] : keys) objects.delete(key);
    },
    async list(prefix) {
      const matches = [...objects.values()].filter((object) => object.key.startsWith(prefix));
      return { objects: matches.map(describe), cursor: undefined };
    },
    presignPut() {
      return Promise.reject(new Error("The memory store can't presign uploads"));
    },
  };
}
