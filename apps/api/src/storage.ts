import { constants } from 'node:fs'
import {
  access,
  lstat,
  mkdir,
  open,
  opendir,
  realpath,
  unlink,
} from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import process from 'node:process'

export const maxDocumentBytes = 10 * 1024 * 1024
const blobId =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/

export function validBlobSize(size: number) {
  return Number.isInteger(size) && size > 0 && size <= maxDocumentBytes
}

export class StorageError extends Error {
  constructor() {
    super('Private file storage is unavailable.')
  }
}

export interface BlobStorage {
  put(id: string, bytes: Uint8Array): Promise<void>
  read(id: string, sizeBytes: number): Promise<Buffer>
  remove(id: string): Promise<void>
}

export interface BlobInventory {
  list(): AsyncIterable<{ id: string; sizeBytes: number; modifiedAt: Date }>
}

function missing(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

async function prepareDirectory(path: string) {
  try {
    if (relative(path, await realpath(path)) !== '') throw new StorageError()
  } catch (error) {
    if (!missing(error)) throw error
    const parent = dirname(path)
    if (parent === path) throw new StorageError()
    await prepareDirectory(parent)
    await mkdir(path, { recursive: true, mode: 0o700 })
  }
}

export class LocalBlobStorage implements BlobStorage, BlobInventory {
  constructor(private readonly root: string) {}

  private async checkRoot() {
    const info = await lstat(this.root)
    if (
      !info.isDirectory() ||
      relative(this.root, await realpath(this.root)) !== '' ||
      (process.platform !== 'win32' && (info.mode & 0o077) !== 0)
    ) {
      throw new StorageError()
    }
  }

  private path(id: string) {
    if (!blobId.test(id)) throw new StorageError()
    return join(this.root, `${id}.blob`)
  }

  async prepare() {
    await prepareDirectory(this.root)
    await this.checkRoot()
    await access(this.root, constants.R_OK | constants.W_OK | constants.X_OK)
  }

  async isReady() {
    try {
      await this.prepare()
      return true
    } catch {
      return false
    }
  }

  async *list() {
    try {
      await this.prepare()
      for await (const entry of await opendir(this.root)) {
        const id = entry.name.slice(0, -'.blob'.length)
        if (!entry.isFile() || entry.name !== `${id}.blob` || !blobId.test(id))
          continue
        const info = await lstat(this.path(id)).catch((error: unknown) => {
          if (missing(error)) return null
          throw error
        })
        if (info?.isFile())
          yield { id, sizeBytes: info.size, modifiedAt: info.mtime }
      }
    } catch {
      throw new StorageError()
    }
  }

  async put(id: string, bytes: Uint8Array) {
    const path = this.path(id)
    if (!validBlobSize(bytes.byteLength)) throw new StorageError()

    try {
      await this.prepare()
      const file = await open(path, 'wx', 0o600)
      try {
        try {
          await file.writeFile(bytes)
          await file.sync()
        } finally {
          await file.close()
        }
      } catch (error) {
        await unlink(path).catch(() => {})
        throw error
      }
    } catch {
      throw new StorageError()
    }
  }

  async read(id: string, sizeBytes: number) {
    const path = this.path(id)
    if (!validBlobSize(sizeBytes)) throw new StorageError()

    try {
      await this.checkRoot()
      const entry = await lstat(path)
      if (!entry.isFile() || entry.nlink !== 1 || entry.size !== sizeBytes) {
        throw new StorageError()
      }
      const file = await open(
        path,
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
      )
      try {
        const info = await file.stat()
        if (
          !info.isFile() ||
          info.ino !== entry.ino ||
          info.dev !== entry.dev ||
          info.nlink !== 1 ||
          info.size !== sizeBytes
        ) {
          throw new StorageError()
        }
        const bytes = Buffer.allocUnsafe(sizeBytes)
        let offset = 0
        while (offset < sizeBytes) {
          const { bytesRead } = await file.read(
            bytes,
            offset,
            sizeBytes - offset,
            offset,
          )
          if (bytesRead === 0) throw new StorageError()
          offset += bytesRead
        }
        if ((await file.stat()).size !== sizeBytes) throw new StorageError()
        return bytes
      } finally {
        await file.close()
      }
    } catch {
      throw new StorageError()
    }
  }

  async remove(id: string) {
    const path = this.path(id)
    try {
      await this.checkRoot()
      await unlink(path).catch((error: unknown) => {
        if (!missing(error)) throw error
      })
    } catch {
      throw new StorageError()
    }
  }
}
