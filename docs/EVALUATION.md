# Evaluation

The gates below were chosen at A01. The C07 run is recorded with its fixed splits, outputs, and limitations. Freeze each later evaluation split, baseline, and target before opening held-out labels. Log gate changes and use a new holdout when tuning has used the old one.

## Data and reproducibility

- Build original or licensed English documents with provenance, licenses, stable IDs, source/submission span annotations, and expectations for quotations and references. Include exact and partial reuse, minor edits, reordering, unrelated texts, common terminology, overlap, multiple sources, and variation in genre and length.
- Include original text that permits redistribution in repository fixtures. For optional external corpora, pin the version and manifest, verify item and dataset rights, and document retrieval and checksums. Evaluate the PAN Text Alignment corpora only if the relevant terms permit the intended use. [PAN Text Alignment](https://pan.webis.de/clef14/pan14-web/text-alignment.html)
- Split by source and related document family before generating variants. Tune using a development split and keep a held-out test split. Track per-case and per-slice sample counts and confidence intervals, with whole-document resampling for metrics calculated from dependent tokens.
- Record code revision, algorithm and model revision, corpus and split hashes, parameters, random seeds, runtime and hardware, thread counts, peak resident memory, and p50/p95 latency. Measure cold and warm loads separately. Preserve raw evaluator outputs and a timestamped results summary.

## Similarity and discovery gates

| Gate | Benchmark setup | Initial acceptance target |
| --- | --- | --- |
| C07 local matching | Supply the relevant sources alongside unrelated and shared-terminology distractors. Report token micro and document macro precision, recall and F1, clean-document false positives, and passage alignment. Pair predicted and annotated passages one-to-one at IoU ≥ 0.5 on both submitted and source ranges for span metrics. | Exact token precision and recall ≥ 0.95. Near-exact token precision ≥ 0.90 and recall ≥ 0.75. No false matches in the small unrelated regression suite. All score and offset oracle cases pass. Report held-out clean-document FPR and representative errors separately. |
| C07 performance | Single CPU job on the provisional 4-vCPU, 8-GiB profile. Benchmark 5,000 input words against 20 pre-extracted sources of up to 5,000 words each. Run at least 30 warm comparisons. Measure extraction, indexing, and cold start separately. | Warm p95 comparison time ≤ 10 seconds and peak worker-plus-engine RSS ≤ 2 GiB for the lexical comparison run. Record uncapped timings and source sizes. |
| E09 discovery | Maintain a set of known permitted sources with provider availability notes and record candidate recall@10 per query and per job, ranking quality, retrieval success, budget exhaustion, and full-text coverage. Test deterministic responses in CI and actual provider behavior via opt-in runs. | Deterministic cases achieve 100% expected candidate and verified-evidence behavior across success and partial failure. In a documented opt-in sample of at least 20 known accessible provider-indexed sources, at least 70% appear in the top ten for a job. Report results outside that sampled coverage as unknown. |
| E09 end-to-end | Run discovery, permitted retrieval, extraction and alignment on the same connected fixtures and live smoke sample. Measure overall matched word precision and recall, discovery misses and permissibly retrieved source rate separately. | No verified evidence from metadata or blocked sources. Deterministic expected matches pass. Live checks demonstrate at least one permitted, retrieved, correctly aligned passage for the connected workflow and record failures by stage. |
| F05 semantic candidates | Benchmark human paraphrases, unrelated passages, and related-topic hard negatives. Use a disjoint source split and report precision, recall, coverage, latency and memory. | At the locked threshold, precision ≥ 0.80 and recall ≥ 0.60 on the held-out set. Keep weaker outputs disabled pending evaluation. Verified score is invariant to semantic findings. |

Candidate retrieval recall is the fraction of gold sources retrieved at the specified rank cutoff. Count verified alignment independently using known sources, then measure the combined pipeline from submission to evidence.

### C07 local benchmark

Recorded 2026-12-12 against the frozen Apache-2.0 original fixtures and the exact and near-exact profiles from C04 and C05. The committed results record corpus and engine file hashes, per-case errors, bootstrap intervals, and all 30 warm timings. Token metrics count attributed submitted positions per source, and span metrics pair submitted and source ranges one-to-one. The fixture set contains three development cases and eight held-out cases from separate document families. [Corpus](../tests/fixtures/similarity/corpus.json) · [Measured results](../tests/fixtures/similarity/reference-results.json)

| Held-out metric | Exact | Near-exact |
| --- | ---: | ---: |
| Token micro precision / recall / F1 | 100% / 100% / 100% | 100% / 97.83% / 98.90% |
| Document macro precision / recall / F1 | 100% / 100% / 100% | 100% / 98.21% / 99.07% |
| Passage precision / recall at 0.5 IoU on both texts | 100% / 100% | 40% / 100% |

Both token gates passed, and neither of the two held-out clean documents produced a false match. The near-exact matcher left one moved word unpaired and returned six extra overlapping spans across the edited cases. The first fixture generation converted some Unicode characters to question marks. The final run restored the intended Unicode strings with the same source families and annotations. These results describe a small regression corpus. The observed clean-document result cannot estimate deployment-wide error rates.

The warm lexical run compared 5,000 words against twenty 5,000-word pre-extracted sources. With one Python 3.13.5 process pinned to four logical CPUs on a Windows 11 Intel i7-1185G7 host, the 30 warm jobs measured 4.15 seconds at p50 and 5.17 seconds at p95. The first job took 3.79 seconds and peak engine RSS was 41.8 MiB. Separate samples measured 0.37 seconds for cold process import, 0.63 seconds for TXT extraction and preprocessing, and 0.011 seconds for a pre-tokenized source bigram index. The host had 16 GiB RAM. These engine timings exclude HTTP, Redis, and worker scheduling. [Raw timings](../tests/fixtures/similarity/reference-results.json)

A separate operational run completed the same 20-source workload through BullMQ, PostgreSQL, and the analyzer HTTP service in 28.28 seconds. The highest of nine combined working-set samples for the Node worker and Python analyzer process tree was 209.2 MiB. This run measures end-to-end job latency and sampled memory once. [Operational sample](../tests/fixtures/similarity/reference-results.json)

### E09 connected benchmark

The frozen sample contains 20 distinct PMCID records from the Europe PMC catalog. Selection used hosted, open-access records with a reported CC BY license from the catalog query `TITLE:wetlands AND OPEN_ACCESS:Y AND LICENSE:cc-by AND FIRST_PDATE:[2024-01-01 TO 2025-12-31]`. Each case uses one short title fragment chosen before phrase searches. The opt-in script runs the production search adapter with a 10-candidate cap, measures recognition and rank for the expected PMCID, retrieves the recognized article through the approved PMC XML transport, and verifies an 18-word exact passage with the local extractor and matcher. [Frozen sample](../tests/fixtures/similarity/connected-live.json) · [Live benchmark](../tests/benchmarks/connected-live.mjs)

The first search run ranked all 20 expected articles first. Europe PMC's own full-text route returned no usable responses during that run, including a spot-checked HTTP 500. The documented PMC EFetch route returned licensed JATS for the same public identifiers with the article-level verification intact. The search route receives only the public title fragment. Retrieval receives only the PMCID and fixed request parameters. [PMC approved channels](https://pmc.ncbi.nlm.nih.gov/tools/developers/)

The final run on 2026-12-19 UTC passed both live gates. Its manifest SHA-256 was `d61b15d312e9fa1053e709bafa1cf5ca27d3932b8771b0f3710f51e65a16ffcb`.

| Metric | Result |
| --- | --- |
| Recognition in the first 10 results | 20/20 (100%), all at rank one |
| Mean reciprocal rank | 1.00 |
| Search latency | 827 ms p50, 3,238 ms p95 |
| Licensed text retrieved and correctly aligned | 13/20 attempts (65%) |
| Full-text responses outside the extraction or license policy | 7/20 attempts |
| Expected exact words aligned in accepted positive probes | 234/234 (100%) |

The deterministic connected fixture uses real extraction and alignment and checks six expected matched words with their source offsets, including a supplementary Unicode character. It also verifies that unknown or mismatched rights and failed searches contribute zero matched words and that a run without comparable evidence reports an unavailable score. Run the gate with `npm run benchmark:connected -- --live`. The live title queries favor known-item recognition, and the positive alignment probe uses text directly from the retrieved article. These results cover the documented sample, providers, and run date. [Connected fixture](../apps/worker/tests/connected.integration.mjs)

### F01 CPU embedding feasibility

The F01 comparison uses six original English groups. Each has a source-like query, a paraphrase, a topically similar statement with a different fact or order, and an unrelated passage. The same groups and preprocessing were used for all profiles. Both MiniLM profiles use attention-mask mean pooling. The BGE profile uses the first token vector in symmetric passage comparison. All vectors are L2-normalized and all profiles receive at most 256 tokens, including special tokens. [Corpus](../tests/fixtures/similarity/embedding-feasibility.json) · [Pinned artifacts](../services/analysis/textora_analysis/embedding_models.json)

The harness measures asset validation and model loading, the first embedding, and 30 warm timings each for one short passage and for eight 256-token passages. It runs each profile in a separate CPU process with up to four logical CPUs and two ONNX Runtime inference threads, and records that process's peak resident memory. The artifact digests, dependency versions, batch composition test, raw timings, and per-case cosine scores are written to the result file. [Benchmark procedure](TESTING.md#embedding-feasibility-checks)

Measured on 2026-12-19 with Python 3.13.5 and an Intel Core i7-1185G7 under Windows 11. Process memory includes the local weights, tokenizer, and Python runtime. Cold load includes local integrity checks and session initialization.

| Profile | Local assets (MiB) | Cold load (ms) | First embedding (ms) | Warm short p50 / p95 (ms) | Warm 8 × 256 p50 / p95 (ms) | Peak RSS (MiB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| MiniLM float32 | 86.7 | 349.1 | 5.7 | 3.7 / 4.5 | 397.8 / 503.0 | 370.8 |
| MiniLM dynamic int8 (AVX2) | 22.4 | 268.4 | 3.3 | 1.6 / 2.8 | 223.3 / 287.2 | 275.8 |
| BGE-small float32 | 127.6 | 461.6 | 8.3 | 8.3 / 9.5 | 866.1 / 1,053.5 | 453.7 |

MiniLM float32 is selected for its measured CPU cost and stable vector across the tested batch compositions. Every profile reproduced the same vector in repeated single-passage runs. Changing the batch composition shifted the int8 MiniLM unit vector by 0.138 in L2 distance. In all six groups, each model ranked the paraphrase above the unrelated text and below the closely worded counterexample. This small development corpus surfaces sensitivity to wording and weak handling of reversed comparisons and event order. F05 evaluates candidate retrieval on a separate held-out corpus before use in reports. [Raw measurements](../tests/fixtures/similarity/embedding-feasibility-results.json)

### F05 held-out semantic evaluation

The frozen evaluation uses Google’s PAWS-Wiki Labeled Final official test split from Hugging Face revision `161ece9501cf0a11f3e48bd356eaa82de46d6a09`. Before inference, the evaluator sorts row IDs by a fixed seeded digest, takes 64 human-judged paraphrases and 64 hard negatives, and excludes repeated or identical sentences. It adds one original unrelated distractor per query. The held-out source differs from the original F01 corpus. Each query ranks its paired sentence and distractor at the shipped cosine threshold of 0.80 and top 12 limit. The measurements describe ranking and threshold decisions in this two-candidate set. The repository records scores and dataset IDs. [PAWS-Wiki](https://github.com/google-research-datasets/paws) · [Dataset terms](https://github.com/google-research-datasets/paws/blob/master/LICENSE) · [Pinned test split](https://huggingface.co/datasets/google-research-datasets/paws/tree/161ece9501cf0a11f3e48bd356eaa82de46d6a09/labeled_final)

On the F01 Windows CPU host, the pinned MiniLM float32 profile evaluated 128/128 queries and truncated zero.

| Measure | Result |
| --- | --- |
| Precision at cosine 0.80 | 63/127 (49.6%) |
| Recall at cosine 0.80 | 63/64 (98.4%) |
| Hard-negative selections | 64/64 |
| Unrelated selections | 0/128 |
| Warm local encoder and scorer per two-candidate query, p50 / p95 | 13.2 / 22.6 ms |
| Cold model load / peak process RSS | 336.6 ms / 360.7 MiB |

The profile met the recall target and missed the 80% precision target. The false positives came from human-judged nonparaphrases with closely related wording. The shipped policy keeps semantic review disabled in the API and browser. Indexing remains available as an operator opt-in. The deterministic PostgreSQL checks cover owner scope, thresholds, top-k, original excerpts, and unchanged verified report output. [Raw measurements](../tests/fixtures/similarity/semantic-heldout-results.json) · [Release policy](../apps/api/src/semantic-policy.json)

## Score oracle

Let the denominator be the number of submitted word positions still eligible after document-level exclusions. The numerator is the union of eligible matched positions from included sources and lexical match types, after minimum-length filtering. Count exact positions first and give near-exact credit only for remaining positions. Preserve every underlying match for source inspection and filter restoration.

- A 50-word document with exact positions `[0,10)` from source A, near-exact positions `[5,15)` from A, and exact positions `[12,20)` from B has 18 exact and two additional near-exact words. Its score is 40%.
- Exclude B and the same document has 10 exact and five additional near-exact words for 30%. Restore B and exclude the final ten unmatched document words as bibliography. The score is 20/40 or 50%.
- No comparable included coverage or no eligible words yields an explicit unavailable state. A successful comparison with an eligible denominator and zero included matches returns 0%.

Test aligned source and submitted slices, repeated phrases, cross-source overlap, source filtering, minimum match length, Unicode normalization expansion, and an empty denominator. Verify counts before rounding percentages for display.

## AI writing assessment

### H01 CPU model feasibility

H01 selects **Tamarillo Tiny INT8** for the H02 experimental harness, with the Fakespot RoBERTa-base INT8 export as a comparison baseline. Both candidates passed the CPU feasibility budget. The selected export had lower warm latency and peak working set in this run. Both cards declare Apache-2.0 for their weights. The Fakespot export uses a third-party conversion and the identical tokenizer from the original checkpoint, and its technical report describes a broader ensemble than the public classifier. H01 records publisher-declared weight licenses separately from training-data provenance. Keep model binaries out of the application distribution and obtain a separate rights review before redistribution. [Tamarillo pinned card](https://huggingface.co/Tamarillo/ai-text-forensics-guard-tiny-en/tree/acfef1ee789731ef2d292f3b1e3bedb1f5f2ec07) · [Fakespot original](https://huggingface.co/fakespot-ai/roberta-base-ai-text-detection-v1/tree/f9cdb14d1f8b105f597d80fa7b56f20c6ea0e9db) · [Fakespot export](https://huggingface.co/ns1703/fakespot-ai-text-detection-onnx/tree/c515fcece05ed34ca5c044059af7650b5ab5848c)

Measured on 2026-12-20 Asia/Karachi time with Python 3.13.5, ONNX Runtime 1.23.2, and a Windows 11 Intel Core i7-1185G7. Each process was pinned to four logical CPUs and used two ONNX inference threads. Cold load includes runtime import, artifact verification, and session setup. Each warm workload has 30 batch-one, pretokenized samples. Both candidates returned two finite logits and identical repeats at 128 and 512 tokens. The budget is 5 seconds cold, 500 ms warm p95 at 512 tokens, and 1 GiB peak working set. [Pinned assets](../tests/fixtures/ai-assessment/h01-models.json) · [Raw measurements](../tests/fixtures/ai-assessment/h01-cpu-results.json)

| Candidate | Assets (MiB) | Cold load (ms) | 128 tokens p50 / p95 (ms) | 512 tokens p50 / p95 (ms) | Peak working set (MiB) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Tamarillo Tiny INT8 | 70.6 | 2,244.9 | 26.2 / 35.9 | 180.1 / 198.2 | 279.1 |
| Fakespot RoBERTa-base INT8 | 123.0 | 861.6 | 56.9 / 69.3 | 338.3 / 384.6 | 437.1 |

The workloads use repeated original prose and measure mechanical feasibility. Accuracy, calibration, and document-level latency remain H04 measurements. Use locally verified tokenizer and ONNX bytes, with CPU-only inference and no inference-time network access. The experimental scope is continuous English academic prose from 128 through 512 tokenizer positions including special tokens per passage. H03 must report the exact submitted UTF-16 ranges and preserve abstention for short, unknown-language, non-English, OCR-damaged or structurally ineligible text. Exclude references, quotes, code, and tables from eligible prose. Use the configured token window for the full passage and abstain when it cannot be represented. H01 sets no supported population or public operating point. [Benchmark commands](TESTING.md#ai-assessment-feasibility-checks)

### Locked H04 evaluation protocol

**Corpora and provenance.** Build separate calibration and sealed holdout cohorts from newly commissioned, opt-in adult academic writing with contemporaneous draft histories and author confirmation, plus separately licensed historical academic prose as a diagnostic human proxy. Match prompts, section types and length distributions across human and generated cases. Use new, locally generated responses to original prompts with recorded generator revision, prompt/template hashes, decoding settings, and seeds. Reserve at least two generator families exclusively for the holdout and prefer checkpoints released after the candidate training cutoff. Record known or unverifiable upstream overlap and remove affected rows from primary independence claims. Collect mixed human–machine cases as a separate diagnostic cohort, including human edits of generated drafts and machine edits of human drafts. Preserve edit histories, mark indeterminate origin explicitly, and have a second reviewer adjudicate passage boundaries before scoring. [Dataset policy](DATA_SOURCES.md#ai-assessment-evaluation-corpora)

**Split and freeze.** Treat shared writer, source article, topic/prompt family, or derived variants as one connected group. Allocate whole groups to calibration or holdout before sampling, with one independent document per group in each primary class. Screen exact and normalized near-duplicates across partitions and any accessible upstream lists, then record the document-family IDs, offsets, authorship basis, licenses, revisions, hashes, generator-family assignments, sampling seed `20261220`, and exclusions in an immutable split manifest. Freeze the actual input segmentation, model and artifact versions, and one calibration-derived operating point before revealing holdout labels. Re-tuning after holdout inspection requires a fresh holdout. RAID can be a separately reported stress test after provenance and license checks. Fakespot reports training on RAID, and Tamarillo reports RAID-based comparison results, so RAID contributes no H04 release-gate rows. [RAID dataset](https://huggingface.co/datasets/liamdugan/raid) · [RAID paper](https://aclanthology.org/2024.acl-long.674/) · [Fakespot technical report](https://github.com/fakespot-ai/apollodft/blob/main/apollo-text.md)

**Minimum counts.** Collect at least 300 independent human and 300 independent generated groups in each of calibration and holdout. Require at least 100 independent relevant class members in every supported slice, including human writing backgrounds, academic domains, short and long eligible passages, and held-out generator families. Prespecify English as a first or additional language from voluntary self-description, plus unknown background. Prespecify humanities, social science, and natural science prose, and token bands 128–255 and 256–512. Report intersecting slice counts and results without substituting an overall pass for a failing or undersized slice. Include at least 100 mixed documents and 50 cases each of short text and unsupported-language text in holdout diagnostics. Keep author metadata minimized and access-controlled. [Research on detector errors across writing backgrounds](https://doi.org/10.1016/j.patter.2023.100779)

**Operating point and baselines.** Use one global pair of cutoffs from 0.05 through 0.95 in increments of 0.05 with lower < upper, applied to the stable softmax AI-class score. Scores at or below the lower cutoff yield low evidence, scores at or above the upper cutoff yield elevated evidence, and scores between them abstain. Gate eligibility before scoring. On calibration, screen pairs using the same FPR, recall and coverage requirements used below. Choose the surviving pair with highest generated recall, then highest overall decision coverage, then highest upper cutoff and lowest lower cutoff. If no pair qualifies, the candidate remains unavailable. Compare with always-abstain and always-low baselines and fit the Fakespot comparison by the same procedure. Baseline results do not change the selected candidate on the sealed holdout.

**Release gate.** Human elevated counts divided by all eligible human cases must be ≤ 2% overall and ≤ 5% in each supported slice. The upper edge of a two-sided 95% Wilson interval must be ≤ 5% overall and ≤ 10% in each supported slice. Require at least 50% decision coverage overall over eligible human and generated inputs and at least 60% generated recall over all eligible generated inputs. Generated abstentions count as misses. Short and unsupported-language control cases must all abstain. Unsupported or insufficiently sampled slices stay outside any supported claims. Use one deterministic, earliest eligible passage per primary document when evaluating the passage gate. Analyze additional dependent passages with 2,000 document-family bootstrap resamples using seed `20261220`. Any proposed document-level score requires a separate preregistered gate. [Wilson confidence interval method](https://www.itl.nist.gov/div898/handbook/prc/section2/prc241.htm)

**Report.** Include denominators, confidence intervals, confusion counts, abstentions, coverage by class and slice, F1 with abstained positives as misses, and precision at 1%, 5%, 10%, and 25% generated prevalence using the measured all-eligible TPR and FPR. Show mixed-document and passage results separately with original-offset validation and boundary agreement. Record cold and warm latency, extraction and tokenization separately, peak RSS, thread counts, software versions, and hardware. Use Brier score and ten equal-width reliability bins on eligible independent cases to diagnose calibration. Probability displays require their own independent calibration and release review. Treat any eventual indicator as optional review context for users and keep it outside grading and disciplinary decisions. [NIST text evaluation study](https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.700-1.pdf)

### H04 evaluation status

H04 is blocked on the independently reviewed calibration and holdout cohorts. The recorded result has no holdout, and release eligibility is false. The harness verifies frozen input hashes, checks labeled group membership and normalized duplicates, freezes cutoffs before a holdout run, and reports the release gates and mixed-author diagnostics. Tests use constructed cases to verify the statistics and gating. A real local model smoke run verifies the H02 and H03 worker path. H04 still needs consented draft histories, independent generator families, and adjudicated mixed examples. [Recorded H04 status](../tests/fixtures/ai-assessment/h04-current.json) · [Corpus rights](DATA_SOURCES.md#ai-assessment-evaluation-corpora) · [Release policy](../apps/api/src/ai-assessment-policy.json)
