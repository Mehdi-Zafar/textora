import Busboy from 'busboy'
import express, { type Request, type RequestHandler } from 'express'
import { extname } from 'node:path'
import { z } from 'zod'
import { documentTitle, type DocumentStore } from './documents.js'
import { sendError } from './errors.js'
import {
  ExtractionUnavailable,
  type ExtractDocument,
  type SavedExtraction,
} from './extraction.js'
import { maxDocumentBytes } from './storage.js'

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

class UploadError extends Error {
  constructor(readonly status: 400 | 413 | 415 | 422) {
    super('Invalid document upload.')
  }
}

function multipart(request: Request) {
  return new Promise<{
    name: string
    title?: string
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
          fields: 1,
          parts: 3,
        },
      })
    } catch {
      reject(new UploadError(400))
      return
    }
    let failure: UploadError | undefined
    let name = ''
    let media = ''
    let title: string | undefined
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
      if (field !== 'title' || info.valueTruncated || info.nameTruncated)
        failure = new UploadError(400)
      title = value
    })
    for (const limit of ['partsLimit', 'fieldsLimit', 'filesLimit']) {
      parser.on(limit, () => {
        failure ??= new UploadError(400)
      })
    }
    parser.on('error', () => reject(new UploadError(400)))
    parser.on('close', () => {
      if (failure || !name) reject(failure ?? new UploadError(400))
      else resolve({ name, title, media, bytes: Buffer.concat(chunks) })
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

async function uploadInput(request: Request) {
  if (request.is('application/json')) {
    const input = pastedText.safeParse(request.body)
    if (!input.success) throw new UploadError(400)
    return {
      title: input.data.title,
      mediaType: fileTypes['.txt'],
      bytes: Buffer.from(input.data.text, 'utf8'),
    }
  }
  const { name, title, media, bytes } = await multipart(request)
  const extension = extname(name).toLowerCase()
  if (!Object.hasOwn(fileTypes, extension)) throw new UploadError(415)
  const mediaType = fileTypes[extension as keyof typeof fileTypes]
  if (media !== mediaType && media !== 'application/octet-stream')
    throw new UploadError(415)
  const display = documentTitle.safeParse(title ?? name)
  if (!display.success) throw new UploadError(400)
  return { title: display.data, mediaType, bytes }
}

export function uploadHandlers(
  documents: DocumentStore,
  extract: ExtractDocument | undefined,
): RequestHandler[] {
  let busy = false
  const reserve: RequestHandler = (_request, response, next) => {
    if (!extract || busy) {
      if (busy) response.set('Retry-After', '2')
      return sendError(response, 503)
    }
    busy = true
    response.once('close', () => {
      busy = false
    })
    next()
  }

  return [
    reserve,
    readUpload,
    async (request, response) => {
      try {
        const { title, mediaType, bytes } = await uploadInput(request)
        if (bytes.length > maxDocumentBytes) return sendError(response, 413)
        if (!bytes.length) return sendError(response, 422)
        if (!extract || response.destroyed) return
        const result = await extract(mediaType, bytes)
        if (result.status === 'limit') return sendError(response, 413)
        if (result.status === 'invalid') return sendError(response, 422)
        if (response.destroyed) return
        const document = await documents.create(
          response.locals.user.id,
          { title, mediaType },
          bytes,
          result as SavedExtraction,
        )
        response
          .location(`/v1/documents/${document.id}`)
          .status(201)
          .json({ document })
      } catch (error) {
        if (error instanceof UploadError)
          return sendError(response, error.status)
        if (error instanceof ExtractionUnavailable)
          return sendError(response, 503)
        throw error
      }
    },
  ]
}
