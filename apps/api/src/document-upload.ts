import Busboy from 'busboy'
import express, {
  type Request,
  type RequestHandler,
  type Response,
} from 'express'
import { extname } from 'node:path'
import { z } from 'zod'
import { documentTitle, type DocumentStore } from './documents.js'
import { sendError } from './errors.js'
import {
  ExtractionUnavailable,
  type ExtractDocument,
  type SavedExtraction,
} from './extraction.js'
import { sha256 } from './hash.js'
import { LimitError } from './quotas.js'
import { maxDocumentBytes, StorageError } from './storage.js'

const fileTypes = {
  '.pdf': 'application/pdf',
  '.docx':
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.txt': 'text/plain',
} as const
const pastedText = z.strictObject({
  title: documentTitle,
  text: z
    .string()
    .min(1)
    .refine((value) => !/\p{Cs}/u.test(value)),
})
const pastedSource = pastedText.extend({ license: documentTitle.optional() })

class UploadError extends Error {
  constructor(readonly status: 400 | 413 | 415 | 422) {
    super('Invalid document upload.')
  }
}

function multipart(request: Request, allowLicense: boolean) {
  return new Promise<{
    name: string
    fields: { title?: string; license?: string }
    media: string
    bytes: Buffer
  }>((resolve, reject) => {
    let parser: ReturnType<typeof Busboy>
    try {
      parser = Busboy({
        headers: request.headers,
        defParamCharset: 'utf8',
        limits: {
          fileSize: maxDocumentBytes + 1,
          fieldSize: 1024,
          files: 1,
          fields: allowLicense ? 2 : 1,
          parts: allowLicense ? 4 : 3,
        },
      })
    } catch {
      reject(new UploadError(400))
      return
    }
    let failure: UploadError | undefined
    let name = ''
    let media = ''
    const fields: { title?: string; license?: string } = {}
    const chunks: Buffer[] = []
    parser.on('file', (field, stream, info) => {
      if (field !== 'file' || !info.filename) failure = new UploadError(400)
      name = info.filename
      media = info.mimeType
      stream.on('data', (chunk: Buffer) => chunks.push(chunk))
      stream.on('limit', () => {
        failure = new UploadError(413)
      })
      stream.on('error', () => {
        failure ??= new UploadError(400)
      })
    })
    parser.on('field', (field, value, info) => {
      if (
        (field !== 'title' && !(allowLicense && field === 'license')) ||
        info.valueTruncated ||
        info.nameTruncated
      ) {
        failure = new UploadError(400)
        return
      }
      const key = field === 'title' ? 'title' : 'license'
      if (fields[key] !== undefined) failure = new UploadError(400)
      fields[key] = value
    })
    for (const limit of ['partsLimit', 'fieldsLimit', 'filesLimit']) {
      parser.on(limit, () => {
        failure ??= new UploadError(400)
      })
    }
    parser.on('error', () => reject(new UploadError(400)))
    parser.on('close', () => {
      if (failure || !name) reject(failure ?? new UploadError(400))
      else resolve({ name, fields, media, bytes: Buffer.concat(chunks) })
    })
    parser.end(request.body)
  })
}

export const batchFileLimit = 5
export const batchBodyLimit = 24 * 1024 * 1024

function batchParts(request: Request) {
  return new Promise<
    { name: string; media: string; bytes: Buffer; tooLarge: boolean }[]
  >((resolve, reject) => {
    let parser: ReturnType<typeof Busboy>
    try {
      parser = Busboy({
        headers: request.headers,
        defParamCharset: 'utf8',
        limits: {
          files: batchFileLimit,
          fields: 0,
          parts: batchFileLimit + 1,
          fileSize: maxDocumentBytes + 1,
        },
      })
    } catch {
      reject(new UploadError(400))
      return
    }
    let malformed = false
    let exceedsCount = false
    const parts: {
      name: string
      media: string
      bytes: Buffer
      tooLarge: boolean
    }[] = []
    parser.on('file', (field, stream, { filename, mimeType }) => {
      if (field !== 'file' || !filename) malformed = true
      const part = {
        name: filename,
        media: mimeType,
        bytes: Buffer.alloc(0),
        tooLarge: false,
      }
      const chunks: Buffer[] = []
      parts.push(part)
      stream.on('data', (chunk: Buffer) => chunks.push(chunk))
      stream.on('end', () => {
        part.bytes = Buffer.concat(chunks)
      })
      stream.on('limit', () => {
        part.tooLarge = true
      })
      stream.on('error', () => {
        malformed = true
      })
    })
    parser.on('fieldsLimit', () => {
      malformed = true
    })
    for (const limit of ['filesLimit', 'partsLimit'])
      parser.on(limit, () => {
        exceedsCount = true
      })
    parser.on('error', () => reject(new UploadError(400)))
    parser.on('close', () => {
      if (exceedsCount) reject(new UploadError(413))
      else if (malformed || !parts.length) reject(new UploadError(400))
      else resolve(parts)
    })
    parser.end(request.body)
  })
}

const readMultipart = express.raw({
  type: () => true,
  limit: maxDocumentBytes + 16 * 1024,
  inflate: false,
})
const readText = express.json({ limit: 12 * 1024 * 1024, inflate: false })

const readUpload: RequestHandler = (request, response, next) => {
  if (request.is('application/json')) return readText(request, response, next)
  if (request.is('multipart/form-data'))
    return readMultipart(request, response, next)
  sendError(response, 415)
}

async function uploadInput(request: Request, allowLicense: boolean) {
  if (request.is('application/json')) {
    const input = pastedSource.safeParse(request.body)
    if (!input.success || (!allowLicense && input.data.license !== undefined))
      throw new UploadError(400)
    return {
      title: input.data.title,
      mediaType: fileTypes['.txt'],
      bytes: Buffer.from(input.data.text, 'utf8'),
      origin: 'PASTED_TEXT' as const,
      license: input.data.license,
    }
  }
  const { name, fields, media, bytes } = await multipart(request, allowLicense)
  const { title, mediaType } = fileInput(name, media, fields.title)
  const license = documentTitle.optional().safeParse(fields.license)
  if (!license.success) throw new UploadError(400)
  return {
    title,
    mediaType,
    bytes,
    origin: 'LOCAL_FILE' as const,
    license: license.data,
  }
}

function fileInput(name: string, media: string, title?: string) {
  const extension = extname(name).toLowerCase()
  if (!Object.hasOwn(fileTypes, extension)) throw new UploadError(415)
  const mediaType = fileTypes[extension as keyof typeof fileTypes]
  if (media !== mediaType && media !== 'application/octet-stream')
    throw new UploadError(415)
  const display = documentTitle.safeParse(title ?? name)
  if (!display.success) throw new UploadError(400)
  return { title: display.data, mediaType }
}

type Upload = Awaited<ReturnType<typeof uploadInput>>

export function createUploadHandlers(extract: ExtractDocument | undefined) {
  let reserved: Response | undefined
  let processing: Response | undefined
  function release(response: Response) {
    if (reserved === response) reserved = undefined
  }
  const reserve: RequestHandler = (_request, response, next) => {
    if (!extract || reserved) {
      if (reserved) response.set('Retry-After', '2')
      return sendError(response, 503)
    }
    reserved = response
    response.once('close', () => {
      if (processing !== response) release(response)
    })
    next()
  }

  async function analyze(mediaType: Upload['mediaType'], bytes: Buffer) {
    if (bytes.length > maxDocumentBytes) throw new UploadError(413)
    if (!bytes.length) throw new UploadError(422)
    if (!extract) throw new ExtractionUnavailable()
    const result = await extract(mediaType, bytes)
    if (result.status === 'limit') throw new UploadError(413)
    if (result.status === 'invalid') throw new UploadError(422)
    return result as SavedExtraction
  }

  function handle(
    run: (request: Request, response: Response) => Promise<void>,
  ): RequestHandler {
    return async (request, response) => {
      if (response.destroyed) return
      processing = response
      try {
        await run(request, response)
      } catch (error) {
        if (error instanceof UploadError)
          return sendError(response, error.status)
        if (error instanceof ExtractionUnavailable)
          return sendError(response, 503)
        throw error
      } finally {
        processing = undefined
        release(response)
      }
    }
  }

  function single(
    allowLicense: boolean,
    save: (
      response: Response,
      upload: Upload,
      result: SavedExtraction,
    ) => Promise<void>,
  ): RequestHandler[] {
    return [
      reserve,
      readUpload,
      handle(async (request, response) => {
        const upload = await uploadInput(request, allowLicense)
        if (!response.destroyed) {
          const result = await analyze(upload.mediaType, upload.bytes)
          if (!response.destroyed) await save(response, upload, result)
        }
      }),
    ]
  }

  function batch(documents: DocumentStore): RequestHandler[] {
    return [
      (request, response, next) =>
        request.is('multipart/form-data') ? next() : sendError(response, 415),
      reserve,
      express.raw({
        type: 'multipart/form-data',
        limit: batchBodyLimit,
        inflate: false,
      }),
      handle(async (request, response) => {
        const parts = await batchParts(request)
        const accepted = new Map<string, string>()
        const items = []
        for (const [index, part] of parts.entries()) {
          if (response.destroyed) return
          try {
            if (part.tooLarge) throw new UploadError(413)
            const input = fileInput(part.name, part.media)
            const fingerprint = `${input.mediaType}:${sha256(part.bytes)}`
            const same = accepted.get(fingerprint)
            if (same) {
              items.push({ index, status: 'duplicate', documentId: same })
              continue
            }
            const extraction = await analyze(input.mediaType, part.bytes)
            if (response.destroyed) return
            const saved = await documents.create(
              response.locals.user.id,
              input,
              part.bytes,
              extraction,
            )
            accepted.set(fingerprint, saved.id)
            items.push({ index, status: 'saved', documentId: saved.id })
          } catch (error) {
            const status =
              error instanceof UploadError
                ? error.status
                : error instanceof ExtractionUnavailable ||
                    error instanceof StorageError
                  ? 503
                  : error instanceof LimitError
                    ? 409
                    : undefined
            if (!status) throw error
            items.push({ index, status: 'rejected', reason: status })
          }
        }
        if (!response.destroyed) response.json({ items })
      }),
    ]
  }
  return Object.assign(single, { batch })
}

export function uploadHandlers(
  documents: DocumentStore,
  upload: ReturnType<typeof createUploadHandlers>,
) {
  return upload(
    false,
    async (response, { title, mediaType, bytes }, result) => {
      const document = await documents.create(
        response.locals.user.id,
        { title, mediaType },
        bytes,
        result,
      )
      response
        .location(`/v1/documents/${document.id}`)
        .status(201)
        .json({ document })
    },
  )
}
