# Security and privacy

## Application and data

- Use private-by-default storage and server-side ownership checks for documents, versions, sources, jobs, reports, file streams, and exports. Check authorization on nested resources and again at delivery. Use a configured HTTPS origin and deny access by default. P2 links require an explicit scope, expiry, and revocation.
- Accounts use Argon2id with 19 MiB of memory, two iterations, and one lane. Registration requires passwords of at least 15 characters. Valid registration submissions share a response, and sign-in uses the same failure message and performs a password check for unknown addresses. [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- Session cookies are HttpOnly and SameSite Lax. For HTTPS they are Secure and use the host-only cookie prefix. They last seven days and server-side expiry and revocation are authoritative. Every account write requires the configured browser origin. [OWASP session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) · [OWASP CSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- Registration and login share a limit of 20 requests per 15 minutes per connection IP on each API process. Account credential actions use a separate limit with the same settings. The API uses the socket peer, so requests from a reverse proxy share its budget. Recovery uses a high-entropy single-use code enrolled with the current password. Its digest is cleared on reset or password change. [OWASP password reset](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html)
- Serve extracted plain text as text, keep preview or download responses appropriately typed, and use a Content Security Policy and explicit CORS policy where needed. Require service-to-service authentication and restrict internal services and storage to private networks.
- Store blobs outside the public web root under generated IDs. Validate extension and MIME against expected signatures where applicable. Bound upload bytes, expanded archives and entries, pages, extracted text size, time, and memory. Treat plain text as a bounded decoded input. Use isolated extraction with restricted filesystem access and no external network. The current limits are described in the [J03 review](#j03-security-review). Reject corrupt, unsupported, encrypted, or oversize inputs and treat active content as inert. [OWASP file upload](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)
- The local adapter accepts generated version UUIDs as file keys and rejects redirected paths and linked blobs for reads. The document API uses the owner from the server session and checks the document-version relationship. Downloads use a generic attachment name, `no-store`, and `nosniff`. Deletion requires the configured browser origin. [Storage setup](DEPLOYMENT.md#enable-private-document-storage)
- Uploads and renames enforce the same write origin. Extraction requires a service credential and runs in a separate bounded Python process. DOCX extraction reads selected ZIP entries in memory, rejects unsafe archive metadata, and forbids XML DTDs and external entities. It leaves external relationships unopened. The preview renders text through ordinary React text nodes. Parser requests, secrets, text, and filenames stay out of application logs. [Upload setup](DEPLOYMENT.md#enable-document-uploads-and-previews)
- Start with opaque IDs and stage metadata in job payloads and logs. Redact credentials, free-form filenames, submitted content, source snippets, and query fragments. Every workspace request requires an account, and guest use is excluded. Keep private sources out of shared corpora and protect document-linked derived files, reports, indexes, and backups through deletion and retention policies. Administrators need explicit content access rules.

Folders, tags, assignments, batch outcomes, and saved configurations are private to the session owner. Label writes and batch admissions require the configured browser origin. A batch record stores ordered job IDs or rejection codes and resolves accessible job details at read time. Multipart batches share the upload admission slot and retain the same extraction and private storage limits.

Private links disclose a fixed score, applied filters, and aggregate coverage. The recipient presents a bearer token, and its server-side grant expires after the chosen duration or ends when the owner revokes it. Keep the token in the URL fragment and request body. The open response uses `no-store` and `no-referrer`, and request logs omit URLs and bodies. [Referrer policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Referrer-Policy)

Personal notifications are opt-in, delivered inside the authenticated workspace, and limited to analysis outcomes. A pending account deletion restricts workspace access and private links immediately. The API reports deletion complete after removing tracked local blobs and cascading database rows. Public licensed retrieval cache entries and anonymous provider budgets are deployment-level data. [Account deletion](ARCHITECTURE.md#account-settings-and-data-control)

Account limits bound the storage, documents, sources, and queued work one account can hold. They apply per account, so registration on an exposed deployment still needs operator oversight. Cleanup logs carry fixed task names only. It recognizes files by their generated UUID name and skips links, other names, and files under an hour old. The operator must confirm the reported number of files before the command removes any. [Cleanup and retention](ARCHITECTURE.md#cleanup-and-retention)

Deployment administrator access starts disabled for every account and requires a local operator command. The read-only dashboard enforces the current session and role server-side. Administrator status grants no ownership of other users’ content. Administrative responses contain aggregate job and account data, fixed health and role action values, and timestamps. Provider observations carry no submitted queries, DOIs, source URLs, or response bodies. [OWASP authorization](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html) · [Administrative access](ARCHITECTURE.md#administration-health)

## External retrieval

Keep connected discovery opt-in. Enforce provider quotas and content rights in addition to network policy. Use a dedicated outbound path that permits HTTP(S) only and checks both IPv4 and IPv6. Validate each redirect and resolved endpoint, connect only to an approved public address while preserving hostname and certificate validation, and restrict access to private, special-use, loopback and metadata destinations. Bound redirects, deadlines, remote response bytes and decompression. Keep application credentials out of untrusted origin requests.

Public full-text retrieval permits HTTPS to the exact approved PMC endpoint for the selected article. At each redirect the transport checks the new URL and every resolved address. It connects to a validated address while preserving TLS hostname verification. It allows up to two redirects within an eight-second deadline, accepts only identity-encoded XML, and caps the body at 2 MiB. The authenticated analysis service enforces the same XML byte cap and uses an isolated parser with external references and entity resolution disabled. An internal SearXNG installation uses a fixed operator-configured service endpoint. [IANA IPv4 special-purpose registry](https://www.iana.org/assignments/iana-ipv4-special-registry) · [IANA IPv6 special-purpose registry](https://www.iana.org/assignments/iana-ipv6-special-registry) · [Source access and evidence](DATA_SOURCES.md)

SearXNG requires per-job consent before dispatch. The adapter accepts plain search terms and sends them in a form body to the fixed origin, with redirects blocked. Its evidence keeps result metadata and normalized engine names. The operator controls the upstream engines that can receive the phrase. [SearXNG search profile](DATA_SOURCES.md#searxng-search-profile)

Crossref requests use a fixed HTTPS host and reject redirects. The adapter sends the normalized DOI and optional operator contact after provider-specific consent. Each response is subject to a byte cap and timeout. The metadata record retains a response fingerprint and endpoint without the operator contact. The reported URLs remain subject to the public retrieval policy before any future fetch. [Crossref lookup profile](DATA_SOURCES.md#crossref-lookup-profile)

Reference verification requires an owner-authorized report, a same-origin POST, and consent for the exact detected DOI. Title and author comparisons run in the API process with the saved bibliography entry. The API rechecks the session and report before saving the observation. Verification rows are private and cascade on report deletion. [Reference verification](ARCHITECTURE.md#reference-verification)

## J03 security review

The review covered authentication, authorization, parsing, retrieval, dependencies, and the handling of sensitive data. It found no critical defect. The findings below are fixed and have regression tests, except the dependency advisories, which `npm run audit:dependencies` checks. [Security regression suite](TESTING.md#security-regression-suite)

| Finding | Effect | Resolution |
| --- | --- | --- |
| Parser processes could delete, rename, and create files and start some processes. | A flaw in a parser could have damaged files that the service account can write. | The process limits now refuse these operations. |
| Checking a search phrase compared every occurrence with every quotation. | A crafted document could block the API for over a second per request. | The check makes one pass over the quotations. |
| The browser application had no Content Security Policy, and some API responses lacked `nosniff`. | A future injection flaw would have had no second barrier. | The built page carries a policy, and every API response sends restrictive headers. |
| Two packages used by the Prisma command-line tool had high-severity advisories. | The affected MySQL and schema features are unused by Textora. | npm overrides select the patched releases. |
| The analysis service returned its API description without a token. | The internal routes were visible to anyone who could reach the service. | The description is no longer served. |

Remaining risks for operators:

- The parser limits apply to Python code. Native code can bypass them, so run the analysis service under its own account with no access to stored documents. On Windows there is no processor or memory limit for a parser.
- Uploads, single comparisons, and account archives each run one at a time for the whole deployment. An account that sends or reads slowly can delay other users. A reverse proxy that buffers requests and responses reduces this.
- Sign-in limits count connections by address. Behind a proxy all users share one limit, so the proxy needs its own limit per client.
- Account limits cover original files and record counts. Extracted text, indexes, and reports also use database space, so monitor its size.
- The bundled PostgreSQL configuration connects the application as the database owner. A restricted role is part of the deployment milestone. [J06](../TASKS.md#phase-j--production-readiness)

## Acceptance gates

| Milestones | Security verification |
| --- | --- |
| B01–B09 | Verify session revocation and CSRF behavior, ownership at every private file endpoint, safe storage paths, upload rejection, and isolated extraction limits. |
| C08–D09 | Verify owner-scoped job and report access, cancellation/retry consistency, escaping in the reader, and private PDF export. |
| E06–E09 | Exercise allowed and disallowed destinations, redirects, authorization and license eligibility, response limits, consent, and quotas with deterministic fixtures. |
| I08–J08 | Verify expiry, revocation and deletion across storage, reports and indexes. Review dependency advisories, audit logs, service isolation, backups, and recovery before release. |

The D09 browser gate verifies that unauthenticated sessions cannot read the report view, another account cannot open the report or export its PDF, and an authorized export uses `no-store`. Deleting the submission removes access to the saved report and its export while the owned reference remains available. [D09 browser checks](TESTING.md#frontend-checks)
