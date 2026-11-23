// ============================================================================
// File: src/signals.ts
// Purpose:
//   Extract deterministic raw assurance signals from qualified evidence snapshots.
// ============================================================================

import { computeDomainSeparatedSha3_512V1 } from "./canonical.js";
import {
  QUALIFIED_EVIDENCE_SNAPSHOT_DOMAIN_SEPARATOR_V1,
  type QualifiedEvidenceSnapshotV1,
} from "./snapshot.js";

export type VeraAnchorSignalIdV1 =
  | "evidence.population_coverage"
  | "evidence.qualified_observation_ratio"
  | "evidence.qualified_equivalence_group_count"
  | "evidence.collapsed_observation_count";

export type VeraAnchorSignalCategoryV1 = "assurance" | "diagnostic";

export type VeraAnchorRatioSignalValueV1 = Readonly<{
  kind: "ratio";
  numerator: number;
  denominator: number;
}>;

export type VeraAnchorCountSignalValueV1 = Readonly<{
  kind: "count";
  value: number;
}>;

export type VeraAnchorSignalValueV1 =
  | VeraAnchorRatioSignalValueV1
  | VeraAnchorCountSignalValueV1;

export type VeraAnchorSignalV1 =
  | Readonly<{
      id: VeraAnchorSignalIdV1;
      category: VeraAnchorSignalCategoryV1;
      status: "available";
      value: VeraAnchorSignalValueV1;
      basis: string;
    }>
  | Readonly<{
      id: VeraAnchorSignalIdV1;
      category: VeraAnchorSignalCategoryV1;
      status: "unavailable";
      reason_code:
        | "POPULATION_NOT_COMPLETE"
        | "ELIGIBLE_POPULATION_EMPTY";
    }>;

export type VeraAnchorSignalSnapshotV1 = Readonly<{
  schema: "VeraAnchorSignalSnapshotV1";
  source_snapshot_digest: string;
  effective_at: string;
  population_basis: "provider_complete" | "submitted_sample" | "unknown";
  signals: readonly VeraAnchorSignalV1[];
}>;

export type VeraAnchorSignalExtractionFailureCodeV1 =
  | "INVALID_SNAPSHOT"
  | "SNAPSHOT_DIGEST_MISMATCH";

export type VeraAnchorSignalExtractionResultV1 =
  | Readonly<{
      ok: true;
      signal_snapshot: VeraAnchorSignalSnapshotV1;
    }>
  | Readonly<{
      ok: false;
      code: VeraAnchorSignalExtractionFailureCodeV1;
    }>;

function safeCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function validDigest(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{128}$/.test(value);
}

function populationCoverageSignal(
  basis: VeraAnchorSignalSnapshotV1["population_basis"],
  eligible: number | null,
  observed: number | null
): VeraAnchorSignalV1 {
  if (basis !== "provider_complete") {
    return {
      id: "evidence.population_coverage",
      category: "assurance",
      status: "unavailable",
      reason_code: "POPULATION_NOT_COMPLETE",
    };
  }

  if (eligible === null || observed === null || eligible === 0) {
    return {
      id: "evidence.population_coverage",
      category: "assurance",
      status: "unavailable",
      reason_code: "ELIGIBLE_POPULATION_EMPTY",
    };
  }

  return {
    id: "evidence.population_coverage",
    category: "assurance",
    status: "available",
    value: {
      kind: "ratio",
      numerator: observed,
      denominator: eligible,
    },
    basis: "observed_events_over_eligible_events",
  };
}

export function extractVeraAnchorSignalsV1(
  snapshot: QualifiedEvidenceSnapshotV1
): VeraAnchorSignalExtractionResultV1 {
  const { digest, payload } = snapshot;

  if (
    snapshot.schema !== "QualifiedEvidenceSnapshotV1" ||
    digest.canonicalization !== "RFC8785-JCS" ||
    digest.digest_algorithm !== "SHA3-512" ||
    digest.domain_separator !==
      QUALIFIED_EVIDENCE_SNAPSHOT_DOMAIN_SEPARATOR_V1 ||
    !validDigest(digest.hash)
  ) {
    return { ok: false, code: "INVALID_SNAPSHOT" };
  }

  let computedDigest: string;

  try {
    computedDigest = computeDomainSeparatedSha3_512V1(
      QUALIFIED_EVIDENCE_SNAPSHOT_DOMAIN_SEPARATOR_V1,
      {
        schema: "QualifiedEvidenceSnapshotV1",
        payload,
      }
    );
  } catch {
    return { ok: false, code: "INVALID_SNAPSHOT" };
  }

  if (computedDigest !== digest.hash) {
    return { ok: false, code: "SNAPSHOT_DIGEST_MISMATCH" };
  }

  const population = payload.population;

  if (
    !safeCount(population.projected_observations) ||
    !safeCount(population.qualified_observations) ||
    !safeCount(population.qualified_equivalence_groups) ||
    !safeCount(population.collapsed_observations) ||
    population.projected_observations === 0 ||
    population.qualified_observations > population.projected_observations ||
    population.qualified_equivalence_groups >
      population.qualified_observations ||
    population.collapsed_observations !==
      population.qualified_observations -
        population.qualified_equivalence_groups
  ) {
    return { ok: false, code: "INVALID_SNAPSHOT" };
  }

  return {
    ok: true,
    signal_snapshot: {
      schema: "VeraAnchorSignalSnapshotV1",
      source_snapshot_digest: digest.hash,
      effective_at: payload.window.effective_at,
      population_basis: population.basis,
      signals: [
        populationCoverageSignal(
          population.basis,
          population.eligible_events,
          population.observed_events
        ),
        {
          id: "evidence.qualified_observation_ratio",
          category: "assurance",
          status: "available",
          value: {
            kind: "ratio",
            numerator: population.qualified_observations,
            denominator: population.projected_observations,
          },
          basis: "qualified_observations_over_projected_observations",
        },
        {
          id: "evidence.qualified_equivalence_group_count",
          category: "diagnostic",
          status: "available",
          value: {
            kind: "count",
            value: population.qualified_equivalence_groups,
          },
          basis: "proven_same_equivalence_groups",
        },
        {
          id: "evidence.collapsed_observation_count",
          category: "diagnostic",
          status: "available",
          value: {
            kind: "count",
            value: population.collapsed_observations,
          },
          basis: "qualified_observations_minus_equivalence_groups",
        },
      ],
    },
  };
}