import { z } from 'zod'
import type { MetadataCandidate } from './discovery.js'
import { normalizeDoi } from './doi.js'
import type { ExtractDocument } from './extraction.js'
import { sha256 } from './hash.js'
import { metadataText, publicationYear } from './provider-http.js'
import { SourceResponseError, type RetrievePublic } from './public-retrieval.js'

const api = 'https://www.ebi.ac.uk/europepmc/webservices/rest'
const pmcId = /^PMC[1-9]\d{0,10}$/u
const record = z.record(z.string(), z.unknown())
const licenseUrl =
  /^https?:\/\/creativecommons\.org\/(licenses\/by\/(?:2\.0|2\.5|3\.0|4\.0)|publicdomain\/zero\/1\.0)\/?$/u

type LicenseFamily = NonNullable<MetadataCandidate['reportedLicenseFamily']>
type LicenseHint = { family: LicenseFamily; url?: string }

function explicitLicense(value: string): LicenseHint | undefined {
  const path = licenseUrl.exec(value.trim())?.[1]
  if (path)
    return {
      family: path.startsWith('licenses/by/') ? 'CC-BY' : 'CC0',
      url: `https://creativecommons.org/${path}/`,
    }
}

function reportedLicense(value: unknown): LicenseHint | undefined {
  if (typeof value !== 'string') return
  const label = value.trim().toLowerCase()
  if (/^cc[ -]by$/u.test(label)) return { family: 'CC-BY' }
  if (label === 'cc0') return { family: 'CC0' }
  return explicitLicense(value)
}

const fullText = (id: string) =>
  `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pmc&id=${id.slice(3)}&retmode=xml&tool=textora`
const articlePage = (id: string) => `https://europepmc.org/articles/${id}`
export const europePmcSearch = `${api}/search`

export function normalizeEuropePmc(value: unknown) {
  const item = record.safeParse(value).data
  if (!item) return
  const pmc =
    typeof item.pmcid === 'string' && pmcId.test(item.pmcid)
      ? item.pmcid
      : undefined
  const med =
    typeof item.id === 'string' &&
    /^\d{1,12}$/u.test(item.id) &&
    item.source === 'MED'
      ? item.id
      : undefined
  const identifier = pmc ?? med
  if (!identifier) return
  const license = reportedLicense(item.license)
  const openAccess = item.isOpenAccess === 'Y'
  return {
    identifier,
    title: metadataText(item.title),
    doi: typeof item.doi === 'string' ? normalizeDoi(item.doi) : undefined,
    year: publicationYear(item.pubYear),
    authors:
      typeof item.authorString === 'string'
        ? item.authorString
            .slice(0, 2000)
            .split(',')
            .slice(0, 50)
            .flatMap((name) => metadataText(name, 160) ?? [])
        : [],
    canonicalUrl: pmc
      ? articlePage(pmc)
      : `https://europepmc.org/article/MED/${med}`,
    fullTextUrl:
      pmc && openAccess && item.inEPMC === 'Y' && license
        ? fullText(pmc)
        : undefined,
    access: openAccess ? ('open' as const) : ('unknown' as const),
    reportedLicenseFamily: license?.family,
    licenseUrls: license?.url ? [license.url] : [],
  }
}

export function permittedArticle(candidate: MetadataCandidate) {
  const { provider, identifier } = candidate.evidence
  const family = candidate.reportedLicenseFamily
  if (
    provider !== 'europe-pmc' ||
    !pmcId.test(identifier) ||
    candidate.access !== 'open' ||
    candidate.canonicalUrl !== articlePage(identifier) ||
    !family
  )
    return
  const url = fullText(identifier)
  if (candidate.fullTextUrl !== url) return
  const license: LicenseHint = { family, url: candidate.licenseUrls[0] }
  return { url, identifier, license }
}

export function matchingArticleLicense(hint: LicenseHint, value: string) {
  const license = explicitLicense(value)
  return license?.family === hint.family &&
    (!hint.url || hint.url === license.url)
    ? license.url
    : undefined
}

/** Verify that the retrieved article and license agree with the metadata. */
export async function retrieveEuropePmcArticle(
  candidate: MetadataCandidate,
  retrieve: RetrievePublic,
  extract: ExtractDocument,
  signal: AbortSignal,
) {
  const article = permittedArticle(candidate)
  if (!article) return { status: 'metadata-only' as const }
  try {
    signal.throwIfAborted()
    const bytes = await retrieve(
      article.url,
      (url) => url.href === article.url,
      signal,
    )
    signal.throwIfAborted()
    if (bytes.byteLength === 0) return { status: 'unavailable' as const }
    if (bytes.byteLength > 2_097_152) return { status: 'invalid' as const }
    const result = await extract(
      'application/vnd.textora.jats+xml',
      bytes,
      signal,
    )
    signal.throwIfAborted()
    if (result.status !== 'ready')
      return {
        status:
          result.status === 'empty' || result.status === 'no_text'
            ? ('unavailable' as const)
            : ('invalid' as const),
      }
    const license =
      result.articleLicense &&
      matchingArticleLicense(article.license, result.articleLicense)
    if (
      !license ||
      result.articleId !== article.identifier ||
      !result.text.trim()
    )
      return { status: 'invalid' as const }
    return {
      status: 'retrieved' as const,
      source: {
        url: article.url,
        text: result.text,
        textSha256: sha256(result.text),
        contentSha256: sha256(bytes),
        license,
        extractionProfile: `${result.profile}/jats-body-v1`,
      },
    }
  } catch (error) {
    const timedOut =
      signal.aborted ||
      (error instanceof Error &&
        (error.name === 'TimeoutError' ||
          (error.cause instanceof Error &&
            error.cause.name === 'TimeoutError')))
    return {
      status: timedOut
        ? ('timed-out' as const)
        : error instanceof SourceResponseError && error.httpStatus === 429
          ? ('limited' as const)
          : ('unavailable' as const),
      ...(error instanceof SourceResponseError
        ? { httpStatus: error.httpStatus, retryAfterMs: error.retryAfterMs }
        : {}),
    }
  }
}
