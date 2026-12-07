# Security and privacy

## Application and data

- Use private-by-default storage and server-side ownership checks for documents, versions, sources, jobs, reports, file streams, and exports. Check authorization on nested resources and again at delivery. Use a configured HTTPS origin and deny access by default. P2 links require an explicit scope, expiry, and revocation.
- Accounts use Argon2id with 19 MiB of memory, two iterations, and one lane. Registration requires passwords of at least 15 characters. Valid registration submissions share a response, and sign-in uses the same failure message and performs a password check for unknown addresses. [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- Session cookies are HttpOnly and SameSite Lax. For HTTPS they are Secure and use the host-only cookie prefix. They last seven days and server-side expiry and revocation are authoritative. Every account write requires the configured browser origin. [OWASP session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) · [OWASP CSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- Registration and login share a limit of 20 requests per 15 minutes per connection IP on each API process. The API uses the socket peer, so requests from a reverse proxy share its budget. Password reset will use narrowly scoped, expiring, single-use tokens.
- Serve extracted plain text as text, keep preview or download responses appropriately typed, and use a Content Security Policy and explicit CORS policy where needed. Require service-to-service authentication and restrict internal services and storage to private networks.
- Store blobs outside the public web root under generated IDs. Validate extension and MIME against expected signatures where applicable. Bound upload bytes, expanded archives and entries, pages, extracted text size, time, and memory. Treat plain text as a bounded decoded input. Use isolated extraction with restricted filesystem access and no external network. Reject corrupt, unsupported, encrypted, or oversize inputs and treat active content as inert. [OWASP file upload](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)
- The local adapter accepts generated version UUIDs as file keys and rejects redirected paths and linked blobs for reads. The document API uses the owner from the server session and checks the document-version relationship. Downloads use a generic attachment name, `no-store`, and `nosniff`. Deletion requires the configured browser origin. [Storage setup](DEPLOYMENT.md#enable-private-document-storage)
- Uploads and renames enforce the same write origin. Extraction requires a service credential and runs in a separate bounded Python process. DOCX extraction reads selected ZIP entries in memory, rejects unsafe archive metadata, and forbids XML DTDs and external entities. It leaves external relationships unopened. The preview renders text through ordinary React text nodes. Parser requests, secrets, text, and filenames stay out of application logs. [Upload setup](DEPLOYMENT.md#enable-document-uploads-and-previews)
- Start with opaque IDs and stage metadata in job payloads and logs. Redact credentials, free-form filenames, submitted content, source snippets, and query fragments. Limit guest retention when guest mode is introduced. Keep private sources out of shared corpora and protect document-linked derived files, reports, indexes, and backups through deletion and retention policies. Administrators need explicit content access rules.

## External retrieval

Keep connected discovery opt-in. Enforce provider quotas and content rights in addition to network policy. Use a dedicated outbound path that permits HTTP(S) only and checks both IPv4 and IPv6. Validate each redirect and resolved endpoint, connect only to an approved public address while preserving hostname and certificate validation, and restrict access to private, special-use, loopback and metadata destinations. Bound redirects, deadlines, remote response bytes and decompression. Keep application credentials out of untrusted origin requests.

Provider base URLs are operator-owned configuration. An internal SearXNG installation is a fixed trusted service endpoint with narrow connectivity. Search-result URLs still pass through the public retrieval controls. Keep the parser isolated from network access. [OWASP SSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) · [Source access and evidence](DATA_SOURCES.md)

## Acceptance gates

| Milestones | Security verification |
| --- | --- |
| B01–B09 | Verify session revocation and CSRF behavior, ownership at every private file endpoint, safe storage paths, upload rejection, and isolated extraction limits. |
| C08–D09 | Verify owner-scoped job and report access, cancellation/retry consistency, escaping in the reader, and private PDF export. |
| E06–E09 | Exercise allowed and disallowed destinations, redirects, authorization and license eligibility, response limits, consent, and quotas with deterministic fixtures. |
| I08–J08 | Verify expiry, revocation and deletion across storage, reports and indexes. Review dependency advisories, audit logs, service isolation, backups, and recovery before release. |
