# Evaluation

The gates below are proposed development targets chosen at A01. No detector, corpus, runtime benchmark, or model assessment has been run. Freeze the evaluation splits, baselines, and targets before opening held-out labels. Log gate changes and use a new holdout when tuning has used the old one.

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

## Score oracle

Let the denominator be the number of submitted word positions still eligible after document-level exclusions. The numerator is the union of eligible matched positions from included sources and lexical match types, after minimum-length filtering. Count exact positions first and give near-exact credit only for remaining positions. Preserve every underlying match for source inspection and filter restoration.

- A 50-word document with exact positions `[0,10)` from source A, near-exact positions `[5,15)` from A, and exact positions `[12,20)` from B has 18 exact and two additional near-exact words. Its score is 40%.
- Exclude B and the same document has 10 exact and five additional near-exact words for 30%. Restore B and exclude the final ten unmatched document words as bibliography. The score is 20/40 or 50%.
- No comparable included coverage or no eligible words yields an explicit unavailable state. A successful comparison with an eligible denominator and zero included matches returns 0%.

Test aligned source and submitted slices, repeated phrases, cross-source overlap, source filtering, minimum match length, Unicode normalization expansion, and an empty denominator. Verify counts before rounding percentages for display.

## AI writing assessment

H01 must document model rights, CPU requirements, suitable input length, independent datasets, and supported groups before integration. Evaluate RAID as a benchmark candidate, confirm rights for each subset used, and add independently sourced licensed academic material so the evaluation reflects Textora's use case. Use human, generated, and mixed texts with known provenance. Include held-out generator families, lengths, academic domains, and writing backgrounds. Include short and unsupported-language cases for abstention. [RAID benchmark](https://github.com/liamdugan/raid) · [Research on detector errors across writing backgrounds](https://doi.org/10.1016/j.patter.2023.100779)

Pre-register operating points and minimum slice sizes in H01. For H04, require human false-positive point estimates ≤ 2% overall and ≤ 5% per supported slice, with upper 95% confidence bounds ≤ 5% and ≤ 10%, respectively. Require at least 50% overall decision coverage and 60% recall for generated examples, counting abstentions as non-detections for recall. Show precision at documented class prevalences, F1, false negatives, abstention, runtime, and the numerator and denominator for each subgroup. Report mixed-authorship and passage results separately and validate offsets and agreement on label boundaries.

Require independent calibration evidence before displaying probabilities. Keep any unsupported output unavailable or experimental according to its measured evidence. Assessment outputs cannot independently determine grades or discipline.
