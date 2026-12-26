import {
    CopyObjectCommand,
    DeleteObjectCommand,
    DeleteObjectsCommand,
    GetObjectCommand,
    HeadBucketCommand,
    HeadObjectCommand,
    ListObjectsV2Command,
    PutObjectCommand,
    S3Client,
    S3ServiceException,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export const bucket = process.env.S3_BUCKET ?? "linger";

export function s3Client(endpoint: string): S3Client {
    return new S3Client({
        endpoint,
        region: process.env.S3_REGION ?? "auto",
        forcePathStyle: (process.env.S3_FORCE_PATH_STYLE ?? "true") === "true",
        credentials: {
            accessKeyId: process.env.S3_ACCESS_KEY_ID ?? "linger",
            secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "linger-local",
        },
        requestChecksumCalculation: "WHEN_REQUIRED",
        responseChecksumValidation: "WHEN_REQUIRED",
    });
}

const endpoint = process.env.S3_ENDPOINT ?? "http://localhost:8174";

export const s3 = s3Client(endpoint);

export function signerFor(env: Record<string, string | undefined> = process.env): S3Client {
    return env.S3_PUBLIC_ENDPOINT ? s3Client(env.S3_PUBLIC_ENDPOINT) : s3;
}

export const signer = signerFor();

export const UPLOAD_SECONDS = 15 * 60;
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
export const PHOTO_SECONDS = 60 * 60;

export type ShotVariant = "original" | "developed" | "thumb";

export const keys = {
    event: (eventId: string) => `events/${eventId}/`,
    cover: (eventId: string) => `events/${eventId}/cover.jpg`,
    coverFolder: (eventId: string, uploadId: string) => `events/${eventId}/covers/${uploadId}/`,
    coverUpload: (eventId: string, uploadId?: string): string =>
        uploadId
            ? `${keys.coverFolder(eventId, uploadId)}upload.jpg`
            : `events/${eventId}/cover-upload.jpg`,
    shotFolder: (eventId: string, shotId: string) => `events/${eventId}/shots/${shotId}/`,
    shot: (eventId: string, shotId: string, variant: ShotVariant) =>
        `${keys.shotFolder(eventId, shotId)}${variant}.jpg`,
};

export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/heic", "image/webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

export function uploadUrl(key: string, contentType: ImageType = "image/jpeg"): Promise<string> {
    return getSignedUrl(
        signer,
        new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType }),
        { expiresIn: UPLOAD_SECONDS, signableHeaders: new Set(["content-type"]) },
    );
}

export function downloadUrl(
    key: string,
    seconds = PHOTO_SECONDS,
    client: S3Client = signer,
): Promise<string> {
    return getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key }), {
        expiresIn: seconds,
    });
}

export const IMMUTABLE = "public, max-age=31536000, immutable";

/**
 * A signed URL for a photo that never changes. It's signed from the start of the hour, so every
 * request in that hour gets the same URL and browsers and caches can reuse the download. It stays
 * valid for at least PHOTO_SECONDS.
 */
export function photoUrl(key: string, now = Date.now()): Promise<string> {
    const windowMs = PHOTO_SECONDS * 1000;
    const signingDate = new Date(Math.floor(now / windowMs) * windowMs);
    return getSignedUrl(signer, new GetObjectCommand({ Bucket: bucket, Key: key }), {
        expiresIn: PHOTO_SECONDS * 2,
        signingDate,
    });
}

export async function put(key: string, data: Buffer, cacheControl?: string): Promise<void> {
    await s3.send(
        new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: data,
            ContentType: "image/jpeg",
            CacheControl: cacheControl,
        }),
    );
}

export async function copy(from: string, to: string): Promise<void> {
    await s3.send(
        new CopyObjectCommand({ Bucket: bucket, CopySource: `${bucket}/${from}`, Key: to }),
    );
}

export async function get(key: string): Promise<Buffer> {
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!res.Body) throw new Error(`Empty object ${key}`);
    return Buffer.from(await res.Body.transformToByteArray());
}

export async function objectSize(key: string): Promise<number | null> {
    try {
        const res = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return res.ContentLength ?? 0;
    } catch (error) {
        if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404) {
            return null;
        }
        throw error;
    }
}

export async function exists(key: string): Promise<boolean> {
    return (await objectSize(key)) !== null;
}

export async function remove(key: string): Promise<void> {
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

export async function list(prefix: string): Promise<string[]> {
    const found: string[] = [];
    let token: string | undefined;
    do {
        const res = await s3.send(
            new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }),
        );
        for (const item of res.Contents ?? []) if (item.Key) found.push(item.Key);
        token = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (token);
    return found;
}

export async function removePrefix(prefix: string): Promise<number> {
    const found = await list(prefix);
    for (let i = 0; i < found.length; i += 1000) {
        const batch = found.slice(i, i + 1000);
        const result = await s3.send(
            new DeleteObjectsCommand({
                Bucket: bucket,
                Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
            }),
        );
        if (result.Errors?.length)
            throw new Error(`Storage failed to delete ${result.Errors.length} objects`);
    }
    return found.length;
}

export async function healthy(): Promise<boolean> {
    try {
        await s3.send(new HeadBucketCommand({ Bucket: bucket }));
        return true;
    } catch {
        return false;
    }
}
