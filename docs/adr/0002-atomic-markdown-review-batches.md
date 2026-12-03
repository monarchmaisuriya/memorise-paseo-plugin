# 0002. Publish memory reviews as atomic Markdown batches

- Status: accepted
- Date: 2026-12-03
- Supersedes: none
- Related records: none
- Owner: memory store
- Stakeholders: memory reviewers and local plugin installations
- Review when: multiple writers must share a store, or batch read cost becomes measurable

## Context

Approval currently writes a memory then removes its proposal; merges mutate multiple files separately. New creates allocate random IDs. [verified: server/proposals.ts:174-201; server/store.ts:113-138]

## Assumptions and unknowns

One plugin process owns writes, matching the current store queue. Power-loss durability is not established; this design targets process interruption and failed filesystem operations, not device loss. [verified: server/store.ts:38-57]

## Decision drivers

Coherent review visibility and repeat safety come first; retain Markdown source of truth and ordinary editing second; avoid a new database migration.

## Options considered

| Aspect | Atomic Markdown batch | Intent journal/replay | SQLite source migration |
| --- | --- | --- | --- |
| Mechanism | Stage complete files, publish directory once | Record intent and recover individual writes | Transactional rows |
| Fit | Existing Markdown parse/versioning retained | Flat files retained; reads require recovery gating | Replaces current source |
| Cost | New reader/deletion paths | Recovery state machine | Broad migration |
| Failure | Old writer cannot see batches | Journal conflicts/replay bugs | Migration and dual-write errors |
| Choice | Selected for scoped single-writer process-crash invariant | Rejected because serving reads during recovery complicates correctness | Rejected because disproportionate scope |

Keeping the current review path fails repeat safety after cleanup failure. [verified: server/capture.test.ts:430-438]

## Decision

The memory store stages one successor Markdown record and its receipt in one private directory and publishes the directory as one review commit. Proposal ID identifies the review and its new result. A merge successor names its primary predecessor with supersedes and secondary predecessors with optional mergedFrom links; a retirement is a retired successor. No review rewrites a target's original file. Current-version derivation includes both links; deletion follows the full predecessor graph oldest first and removes all physical copies. A committed receipt remains after proposal cleanup and memory deletion, so retry returns the original outcome without recreating data. Individual later memory files override batch copies by ID. All target validation occurs inside the store mutation queue before staging.

Project-key consolidation publishes the complete incoming snapshot and completed review identities in one migration directory before renaming source copies aside. History follows the same predecessor graph as visibility and deletion. Physical deletion removes fallback batch copies before ordinary overrides to avoid exposing stale controls on interruption. Review approval binds the payload to the explicitly requested project before mutation.

Each migration also retains its source project and complete transferred record IDs independently of the live memory files. A repeated consolidation finishes cleanup but never reimports an already-transferred ID deleted at the destination.

## Consequences

- Good: readers see the old state or a complete review batch, not half a merge; retries have stable identity.
- Bad: older writers do not understand the layout; reading and deletion must include batch copies; receipts retain review identifiers after memory deletion but no memory body once its copies are removed.
- Reversible: only with a compatible forward converter or pre-upgrade backup restore. Never run an older writer over stores that contain batches. Reconsider if read amplification or multi-writer needs outweigh Markdown portability.

## Transition

Old standalone files remain readable. Upgrade the single writer before committing batches. Keep a pre-upgrade local data backup. Do not downgrade once batches exist; retain post-upgrade data separately if backup restore is needed. No automatic migration or deletion of old memory files.

## How we will know it is followed

Fault-injected staging, publish and cleanup tests; process-restart retry; full merge visibility; same-ID edit precedence; delete-without-resurrection; foreign/stale target refusal; legacy file reads.
