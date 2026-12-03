// ============================================================================
// File: src/signals.ts
// Purpose:
//   Extract deterministic raw trust signals from qualified evidence snapshots.
// ============================================================================

import { computeDomainSeparatedSha3_512V1 } from "./canonical.js";
import type {
  ExecutionOutcomeStateV1,
  ObservationQualificationDecisionV1,
  PopulationBasisV1,
} from "./contracts.js";
import {
  QUALIFIED_EVIDENCE_SNAPSHOT_DOMAIN_SEPARATOR_V1,
  type QualifiedEvidenceSnapshotV1,
} from "./snapshot.js";

export type VeraAnchorSignalIdV1 =
  | "veraanchor.evidence.population_coverage"
  | "veraanchor.evidence.qualified_observation_ratio"
  | "veraanchor.execution.outcome_coverage"
  | "veraanchor.execution.operational_completion_ratio"
  | "veraanchor.evidence.qualified_equivalence_group_count"
  | "veraanchor.evidence.collapsed_observation_count";

export type VeraAnchorSignalCategoryV1 =
  | "quality"
  | "assurance"
  | "diagnostic";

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

export type VeraAnchorSignalMissingReasonV1 =
  | "POPULATION_NOT_COMPLETE"
  | "ELIGIBLE_POPULATION_EMPTY"
  | "NO_QUALIFIED_EQUIVALENCE_GROUPS"
  | "NO_QUALIFIED_TERMINAL_OUTCOMES";

export type VeraAnchorSignalV1 =
  | Readonly<{
      id: VeraAnchorSignalIdV1;
      category: VeraAnchorSignalCategoryV1;
      status: "ok";
      value: VeraAnchorSignalValueV1;
      basis: string;
    }>
  | Readonly<{
      id: VeraAnchorSignalIdV1;
      category: VeraAnchorSignalCategoryV1;
      status: "missing";
      reason_code: VeraAnchorSignalMissingReasonV1;
    }>;

export type VeraAnchorSignalSnapshotV1 = Readonly<{
  schema: "VeraAnchorSignalSnapshotV1";
  source_snapshot_digest: string;
  effective_at: string;
  population_basis: PopulationBasisV1;
  signals: readonly VeraAnchorSignalV1[];
}>;

export type VeraAnchorSignalExtractionFailureCodeV1 =
  | "INVALID_SNAPSHOT"
  | "SNAPSHOT_DIGEST_MISMATCH"
  | "CONFLICTING_EQUIVALENT_OUTCOMES";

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

function hasPassedOutcomeClaim(
  decision: ObservationQualificationDecisionV1
): boolean {
  return decision.claims.some(
    (claim) =>
      claim.claim === "execution_outcome" &&
      claim.status === "pass"
  );
}

function populationCoverageSignal(
  basis: PopulationBasisV1,
  eligible: number | null,
  observed: number | null
): VeraAnchorSignalV1 {
  if (basis !== "complete" && basis !== "provider_complete") {
    return {
      id: "veraanchor.evidence.population_coverage",
      category: "assurance",
      status: "missing",
      reason_code: "POPULATION_NOT_COMPLETE",
    };
  }

  if (eligible === null || observed === null || eligible === 0) {
    return {
      id: "veraanchor.evidence.population_coverage",
      category: "assurance",
      status: "missing",
      reason_code: "ELIGIBLE_POPULATION_EMPTY",
    };
  }

  return {
    id: "veraanchor.evidence.population_coverage",
    category: "assurance",
    status: "ok",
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
    population.basis !== "complete" &&
    population.basis !== "provider_complete" &&
    population.basis !== "submitted_sample" &&
    population.basis !== "discovered_public" &&
    population.basis !== "unknown"
  ) {
    return { ok: false, code: "INVALID_SNAPSHOT" };
  }

  if (
    !safeCount(population.projected_observations) ||
    !safeCount(population.qualified_observations) ||
    !safeCount(population.qualified_equivalence_groups) ||
    !safeCount(population.collapsed_observations) ||
    population.projected_observations === 0 ||
    population.qualified_observations >
      population.projected_observations ||
    population.qualified_equivalence_groups >
      population.qualified_observations ||
    population.collapsed_observations !==
      population.qualified_observations -
        population.qualified_equivalence_groups ||
    population.qualified_observations !==
      payload.qualified_observations.length ||
    population.qualified_equivalence_groups !==
      payload.equivalence_groups.length
  ) {
    return { ok: false, code: "INVALID_SNAPSHOT" };
  }

  const observations = new Map(
    payload.qualified_observations.map((observation) => [
      observation.observation_id,
      observation,
    ])
  );

  const decisions = new Map(
    payload.qualification_decisions.map((decision) => [
      decision.observation_id,
      decision,
    ])
  );

  if (
    observations.size !== payload.qualified_observations.length ||
    decisions.size !== payload.qualification_decisions.length
  ) {
    return { ok: false, code: "INVALID_SNAPSHOT" };
  }

  const groupedIds = new Set<string>();
  let terminalGroups = 0;
  let completedGroups = 0;

  for (const group of payload.equivalence_groups) {
    if (!group.observation_ids.length) {
      return { ok: false, code: "INVALID_SNAPSHOT" };
    }

    const states = new Set<ExecutionOutcomeStateV1>();

    for (const id of group.observation_ids) {
      if (groupedIds.has(id)) {
        return { ok: false, code: "INVALID_SNAPSHOT" };
      }
      groupedIds.add(id);

      const observation = observations.get(id);
      const decision = decisions.get(id);

      if (
        !observation ||
        !decision ||
        decision.status !== "qualified"
      ) {
        return { ok: false, code: "INVALID_SNAPSHOT" };
      }

      if (!hasPassedOutcomeClaim(decision)) continue;

      if (
        !observation.outcome ||
        observation.outcome.schema !== "ExecutionOutcomeV1" ||
        observation.outcome.basis !== "operational_lifecycle"
      ) {
        return { ok: false, code: "INVALID_SNAPSHOT" };
      }

      if (
        observation.outcome.state !== "completed" &&
        observation.outcome.state !== "failed" &&
        observation.outcome.state !== "unknown"
      ) {
        return { ok: false, code: "INVALID_SNAPSHOT" };
      }

      if (observation.outcome.state !== "unknown") {
        states.add(observation.outcome.state);
      }
    }

    if (states.size > 1) {
      return {
        ok: false,
        code: "CONFLICTING_EQUIVALENT_OUTCOMES",
      };
    }

    const state = [...states][0];
    if (!state) continue;

    terminalGroups += 1;
    if (state === "completed") completedGroups += 1;
  }

  if (groupedIds.size !== observations.size) {
    return { ok: false, code: "INVALID_SNAPSHOT" };
  }

  const groups = payload.equivalence_groups.length;

  const outcomeCoverage: VeraAnchorSignalV1 =
    groups === 0
      ? {
          id: "veraanchor.execution.outcome_coverage",
          category: "assurance",
          status: "missing",
          reason_code: "NO_QUALIFIED_EQUIVALENCE_GROUPS",
        }
      : {
          id: "veraanchor.execution.outcome_coverage",
          category: "assurance",
          status: "ok",
          value: {
            kind: "ratio",
            numerator: terminalGroups,
            denominator: groups,
          },
          basis:
            "outcome_qualified_terminal_groups_over_qualified_equivalence_groups",
        };

  const completionRatio: VeraAnchorSignalV1 =
    terminalGroups === 0
      ? {
          id: "veraanchor.execution.operational_completion_ratio",
          category: "quality",
          status: "missing",
          reason_code: "NO_QUALIFIED_TERMINAL_OUTCOMES",
        }
      : {
          id: "veraanchor.execution.operational_completion_ratio",
          category: "quality",
          status: "ok",
          value: {
            kind: "ratio",
            numerator: completedGroups,
            denominator: terminalGroups,
          },
          basis:
            "completed_terminal_groups_over_qualified_terminal_groups",
        };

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
          id: "veraanchor.evidence.qualified_observation_ratio",
          category: "assurance",
          status: "ok",
          value: {
            kind: "ratio",
            numerator: population.qualified_observations,
            denominator: population.projected_observations,
          },
          basis:
            "qualified_observations_over_projected_observations",
        },
        outcomeCoverage,
        completionRatio,
        {
          id: "veraanchor.evidence.qualified_equivalence_group_count",
          category: "diagnostic",
          status: "ok",
          value: {
            kind: "count",
            value: population.qualified_equivalence_groups,
          },
          basis: "proven_same_equivalence_groups",
        },
        {
          id: "veraanchor.evidence.collapsed_observation_count",
          category: "diagnostic",
          status: "ok",
          value: {
            kind: "count",
            value: population.collapsed_observations,
          },
          basis:
            "qualified_observations_minus_equivalence_groups",
        },
      ],
    },
  };
}