# Data sources

Provider documentation reviewed 2026-12-06. Usage terms and limits should be rechecked before each adapter ships. A01 verified the published policies. Live responses and available coverage will be measured in E09.

## Local mode

Use uploaded comparison documents, user-authorized repository files, and public documents that were previously indexed with permission. Record who imported the material, its provenance, and any known license. Keep ownership in deduplication and lookup keys so one account cannot discover another account's source. Local mode makes no outbound discovery calls.

## Initial connected providers

| Provider | Purpose and published access | Initial Textora policy |
| --- | --- | --- |
| Crossref | DOI and bibliographic metadata. The free public pool currently allows 5 DOI lookups/s and 1 query/s, concurrency 1. The free polite pool uses a contact and allows 10 lookups/s and 3 queries/s, concurrency 3. [Crossref access and limits](https://www.crossref.org/documentation/retrieve-metadata/rest-api/access-and-authentication/) | Use the free REST endpoint with an optional operator contact. Start at one request/s across the adapter. Respect advertised limits and responses. Treat successful resolution as metadata evidence only. |
| OpenAlex | Academic metadata discovery. The published no-key budget is $0.10/day and the free-key allowance is $1/day without a payment method. Current simple keyword searches cost $1/1,000 calls before add-ons. Daily allowance resets at midnight UTC. [Authentication](https://help.openalex.org/api/authentication/) · [Example costs](https://help.openalex.org/access/example-costs/) · [Pricing](https://help.openalex.org/access/pricing/) | Prefer an operator-supplied free-only key, with no-key mode as an option. Use a dedicated key without prepaid or paid usage. Cap the adapter to 50% of the documented free allowance and one request/s initially. Reserve cost against a shared daily ledger before dispatch and reconcile returned usage and remaining budget. Disable add-ons and the content-download API. Pause when costs or budget cannot be established. |
| arXiv | Scholarly metadata and links for preprints. Its legacy API allows one connection and at most one request every three seconds across operator-controlled machines. Many e-prints carry the arXiv distribution license with limited reuse rights. [API terms](https://info.arxiv.org/help/api/tou.html) · [Article licenses](https://info.arxiv.org/help/license/index.html) | Search within published limits. Link to the abstract page. Retrieve permitted copies only after checking allowed access and article rights for comparison and evidence display. Start with explicitly permissive items, such as CC BY or CC0. Unknown rights leave the result as metadata only. |
| SearXNG | Metasearch operated by the deployer. JSON is enabled on the selected instance. Many public instances disable it. Engines have their own upstream terms and limits. [Search API](https://docs.searxng.org/dev/search_api.html) · [Configured engines](https://docs.searxng.org/user/configured_engines.html) | Use an operator-configured instance and permitted engines. Rate-limit at both ends and honor engine restrictions. Record upstream coverage where the instance exposes it. Apply content checks separately to every result fetched. |

| Evaluated alternative | Fit and decision |
| --- | --- |
| Europe PMC | REST discovery and an open-access full-text XML endpoint for eligible articles. First alternative for E04 if arXiv coverage or terms are insufficient. Verify item licenses and endpoint limits before adding. [Europe PMC web service](https://europepmc.org/RestfulWebService) |
| PubMed Central | Open Access Subset provides useful, explicitly licensed biomedical articles. Rights vary by article. Use NCBI's approved distribution channels if added. [PMC Open Access Subset](https://pmc.ncbi.nlm.nih.gov/tools/openftlist/) |
| Semantic Scholar | Useful graph metadata and candidate discovery. Introductory API keys have a 1 request/s limit. Defer until the initial adapters establish a need. [Academic Graph API](https://www.semanticscholar.org/product/api) |
| CORE | Broader open-access aggregation. CORE requires key registration and applies profile-dependent eligibility and request limits. Defer until the required use and its terms justify a second aggregation adapter. [CORE API](https://content.oacore.vercel.app/services/api) |
| Wikipedia | Broad reference corpus with attribution and share-alike requirements for many pages. Defer until revision-level attribution and evidence display can preserve the applicable terms. [Wikimedia access](https://www.mediawiki.org/wiki/Wikimedia_APIs/Access_policy) · [Content reuse](https://www.mediawiki.org/wiki/Wikimedia_APIs/Content_reuse) |

## From discovery to evidence

1. Use explicit per-job consent for connected analysis and show which providers may receive fragments. Generate bounded queries from distinctive terms or short eligible snippets. Exclude detected sensitive strings and entire documents. Use separately disclosed DOI lookups for citation verification.
2. Normalize title, authors, year, DOI, canonical URL, provider, access status, optional abstract and full-text link, retrieval status, and rights. Rank and deduplicate by canonical URL or DOI, then by content hash after authorized retrieval.
3. Fetch only eligible public content using the controlled retrieval policy in [security](SECURITY.md#external-retrieval). Store access basis and license if known, retrieval timestamp, canonical URL, and text hash. Distinguish the right to access an item from permission to cache it, compare it, and show or export its passages.
4. Count a verified match only when eligible source text was extracted and aligned. Snippets, abstracts received as metadata, metadata fields, and inaccessible PDFs remain discovery evidence. Record searched, skipped, timed-out, failed, deduplicated, and compared sources. Show incomplete coverage in every connected report.

Starting job budgets for E09 are at most three queries per enabled discovery provider, ten candidate records per query, five distinct full-text retrieval attempts, and a 45-second wall budget across the external discovery phase. Retries share it, count against budgets where applicable, honor `Retry-After`, and use bounded backoff. Cap response size, use timeouts, cache only with permission, and stop on exhausted quota or revoked consent. Provider health and budget counters exclude query text and credentials.
