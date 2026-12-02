import { v2 as cloudinary, type UploadApiErrorResponse, type UploadApiResponse } from 'cloudinary'
import type { AppConfig } from '../config/env.js'
import type { ImageAsset } from '../types/common.js'
import { LIMITS } from '../types/enums.js'
import { AppError } from '../utils/AppError.js'
import { logger } from '../utils/logger.js'

/**
 * Server-side image storage (Cloudinary). Files reach the API as multipart
 * uploads, are checked here (real content type from the file bytes, size),
 * then streamed to Cloudinary with the API secret, which never leaves the
 * server. MongoDB stores only the resulting https URL and public ID.
 */

export const IMAGE_FORMATS = ['jpeg', 'png', 'webp', 'avif'] as const
export type ImageFormat = (typeof IMAGE_FORMATS)[number]

export interface UploadFile {
  buffer: Buffer
  originalname: string
  size: number
}

export interface ImageStorage {
  upload(file: UploadFile, folder: string): Promise<ImageAsset>
  /** Deletes an uploaded image. Resolves when the image is gone (or did not exist). */
  destroy(publicId: string): Promise<void>
}

/** Detects the format from the file's magic bytes (the client's file name and MIME type are not trusted). */
export function detectImageFormat(buffer: Buffer): ImageFormat | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg'
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png'
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp'
  if (buffer.length >= 12 && buffer.toString('ascii', 4, 8) === 'ftyp' && ['avif', 'avis'].includes(buffer.toString('ascii', 8, 12))) return 'avif'
  return null
}

/** Rejects the whole request (400) if any file is not an accepted image or too large — before anything is uploaded. */
export function assertValidImages(files: readonly UploadFile[]): void {
  const problems: { file: string; message: string }[] = []
  for (const file of files) {
    if (file.size === 0) problems.push({ file: file.originalname, message: 'is empty' })
    else if (file.size > LIMITS.imageMaxBytes) problems.push({ file: file.originalname, message: `is larger than ${LIMITS.imageMaxBytes / 1024 / 1024} MB` })
    else if (!detectImageFormat(file.buffer)) problems.push({ file: file.originalname, message: 'is not a JPEG, PNG, WebP or AVIF image' })
  }
  if (problems.length) throw new AppError(400, 'INVALID_IMAGE', 'One or more files are not acceptable images.', problems)
}

/** Uploads several files; if any upload fails, the ones that succeeded are deleted again (all or nothing). */
export async function uploadAll(storage: ImageStorage, files: readonly UploadFile[], folder: string): Promise<ImageAsset[]> {
  const results = await Promise.allSettled(files.map((file) => storage.upload(file, folder)))
  const uploaded = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
  if (failed) {
    await destroyQuietly(storage, uploaded.map((i) => i.publicId).filter((id): id is string => Boolean(id)))
    logger.error('Image upload failed', failed.reason instanceof Error ? failed.reason.message : failed.reason)
    throw new AppError(502, 'IMAGE_UPLOAD_FAILED', 'The image could not be uploaded. Please try again.')
  }
  return uploaded
}

/**
 * Deletes images after the database no longer references them. A failure is
 * logged with the public IDs (for manual clean-up in Cloudinary) instead of
 * failing a request whose database change already succeeded.
 */
export async function destroyQuietly(storage: ImageStorage, publicIds: readonly string[]): Promise<void> {
  const results = await Promise.allSettled(publicIds.map((id) => storage.destroy(id)))
  const failed = publicIds.filter((_, i) => results[i]?.status === 'rejected')
  if (failed.length) logger.warn(`Could not delete ${failed.length} image(s) from Cloudinary; delete manually: ${failed.join(', ')}`)
}

function isUploadError(value: unknown): value is UploadApiErrorResponse {
  return typeof value === 'object' && value !== null && 'message' in value
}

export function createCloudinaryStorage(config: NonNullable<AppConfig['cloudinary']>): ImageStorage {
  cloudinary.config({ cloud_name: config.cloudName, api_key: config.apiKey, api_secret: config.apiSecret, secure: true })
  return {
    upload(file, folder) {
      return new Promise<ImageAsset>((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          {
            folder: `${config.folder}/${folder}`,
            resource_type: 'image',
            type: 'upload',
            unique_filename: true,
            use_filename: false,
            overwrite: false,
            // Cloudinary re-checks the format server-side.
            allowed_formats: ['jpg', 'png', 'webp', 'avif'],
            timeout: 60_000,
          },
          (error?: UploadApiErrorResponse, result?: UploadApiResponse) => {
            if (error || !result) {
              reject(new Error(isUploadError(error) ? error.message : 'Cloudinary returned no result'))
              return
            }
            resolve({ url: result.secure_url, publicId: result.public_id, width: result.width, height: result.height })
          }
        )
        stream.end(file.buffer)
      })
    },
    async destroy(publicId) {
      const result = (await cloudinary.uploader.destroy(publicId, { resource_type: 'image', invalidate: true })) as { result?: string }
      if (result.result !== 'ok' && result.result !== 'not found') throw new Error(`Cloudinary destroy returned "${String(result.result)}"`)
    },
  }
}

/** Used when Cloudinary is not configured: image endpoints answer 503 instead of failing obscurely. */
export const unconfiguredStorage: ImageStorage = {
  upload: () => Promise.reject(imageStorageUnavailable()),
  destroy: () => Promise.reject(imageStorageUnavailable()),
}

export function imageStorageUnavailable(): AppError {
  return new AppError(503, 'IMAGE_STORAGE_UNAVAILABLE', 'Image uploads are not configured on the server (CLOUDINARY_* settings).')
}
