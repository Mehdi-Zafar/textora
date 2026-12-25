import { Buffer } from 'node:buffer'
import { lookup } from 'node:dns/promises'
import { addAbortListener } from 'node:events'
import { request } from 'node:https'
import type { IncomingMessage } from 'node:http'
import { BlockList, isIP } from 'node:net'
import { retryDelay } from './provider-http.js'

const excluded = new BlockList()
for (const [address, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.31.196.0', 24],
  ['192.52.193.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['192.175.48.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  excluded.addSubnet(address, bits, 'ipv4')
const globalIPv6 = new BlockList()
globalIPv6.addSubnet('2000::', 3, 'ipv6')
for (const [address, bits] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['2620:4f:8000::', 48],
  ['3fff::', 20],
] as const)
  excluded.addSubnet(address, bits, 'ipv6')

export function publicAddress(address: string, family: number) {
  if (family !== isIP(address)) return false
  if (family === 4) return !excluded.check(address, 'ipv4')
  return (
    family === 6 &&
    globalIPv6.check(address, 'ipv6') &&
    !excluded.check(address, 'ipv6')
  )
}

type Address = { address: string; family: number }
type Resolve = (name: string) => Promise<Address[]>
type Connect = (
  url: URL,
  ip: Address,
  signal: AbortSignal,
) => Promise<IncomingMessage>
const connect: Connect = (url, ip, signal) =>
  new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        agent: false,
        signal,
        family: ip.family,
        servername: url.hostname,
        rejectUnauthorized: true,
        lookup: (_name, options, callback) => {
          if (options.all) callback(null, [ip])
          else callback(null, ip.address, ip.family)
        },
        headers: {
          Accept: 'application/xml, text/xml',
          'Accept-Encoding': 'identity',
          'User-Agent': 'Textora/0.0.0',
        },
        maxHeaderSize: 16_384,
      },
      resolve,
    )
    req.once('error', reject)
    req.end()
  })

async function resolveBeforeDeadline(
  resolve: Resolve,
  hostname: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  let subscription: ReturnType<typeof addAbortListener> | undefined
  try {
    return await Promise.race([
      new Promise<never>((_resolve, reject) => {
        subscription = addAbortListener(signal, () => reject(signal.reason))
      }),
      resolve(hostname),
    ])
  } finally {
    subscription?.[Symbol.dispose]()
  }
}

export type RetrievePublic = (
  url: string,
  allowed: (url: URL) => boolean,
  signal: AbortSignal,
) => Promise<Buffer>

export class SourceResponseError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly retryAfterMs: number,
  ) {
    super('Source response unavailable.')
  }
}

const maxBytes = 2_097_152

export function publicRetrieval(
  resolve: Resolve = (name) => lookup(name, { all: true }),
  open: Connect = connect,
): RetrievePublic {
  return async (input, allowed, deadline) => {
    const signal = AbortSignal.any([deadline, AbortSignal.timeout(8000)])
    if (input.length > 2048) throw new Error('Source destination denied.')
    let url = new URL(input)
    for (let redirects = 0; redirects <= 2; redirects++) {
      if (
        url.protocol !== 'https:' ||
        url.port ||
        url.username ||
        url.password ||
        url.hash ||
        url.href.length > 2048 ||
        !url.hostname.includes('.') ||
        url.hostname.startsWith('[') ||
        isIP(url.hostname) ||
        !allowed(url)
      )
        throw new Error('Source destination denied.')
      const answers = await resolveBeforeDeadline(resolve, url.hostname, signal)
      if (
        !answers.length ||
        answers.length > 32 ||
        answers.some(({ address, family }) => !publicAddress(address, family))
      )
        throw new Error('Source address denied.')
      signal.throwIfAborted()
      const response = await open(url, answers[0]!, signal)
      try {
        if (
          [301, 302, 303, 307, 308].includes(response.statusCode ?? 0) &&
          response.headers.location
        ) {
          url = new URL(response.headers.location, url)
          continue
        }
        const type = response.headers['content-type']
          ?.split(';')[0]
          ?.trim()
          .toLowerCase()
        const encoding = response.headers['content-encoding']
        const declared = response.headers['content-length']
        if (response.statusCode !== 200) {
          const status = response.statusCode ?? 502
          const headers = new Headers()
          const retry = response.headers['retry-after']
          if (retry) headers.set('Retry-After', retry)
          throw new SourceResponseError(
            status,
            retryDelay(headers) || (status === 429 ? 60_000 : 0),
          )
        }
        if (
          !['application/xml', 'text/xml'].includes(type ?? '') ||
          (encoding && encoding.toLowerCase() !== 'identity') ||
          (declared !== undefined &&
            (!/^\d+$/u.test(declared) || Number(declared) > maxBytes))
        )
          throw new Error('Source response unavailable.')
        const chunks: Buffer[] = []
        let size = 0
        for await (const chunk of response as AsyncIterable<Buffer>) {
          size += chunk.byteLength
          if (size > maxBytes) throw new Error('Source size limit.')
          chunks.push(chunk)
        }
        signal.throwIfAborted()
        if (declared !== undefined && Number(declared) !== size)
          throw new Error('Incomplete source response.')
        return Buffer.concat(chunks, size)
      } finally {
        response.destroy()
      }
    }
    throw new Error('Source redirect limit.')
  }
}
