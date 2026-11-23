import { describe, expect, it } from "vitest";

import {
  buildPopulationStatementV1,
  buildQualifiedEvidenceSnapshotV1,
  extractVeraAnchorSignalsV1,
  qualifyTrustObservationsV1,
  type EvidenceLineageV1,
  type EvidenceQualificationPolicyV1,
  type PopulationDeclarationV1,
  type QualificationFindingV1,
  type TrustEvaluationWindowV1,
  type TrustObservationV1,
} from "../../src/index.js";

const POLICY: EvidenceQualificationPolicyV1 = {
  schema: "EvidenceQualificationPolicyV1",
  policy_id: "vera-anchor:execution-qualification",
  policy_version: "1",
  allowed_observation_kinds: ["execution"],
  required_claims: ["subject_binding", "observation_integrity"],
};

const WINDOW: TrustEvaluationWindowV1 = {
  schema: "TrustEvaluationWindowV1",
  effective_at: "2026-11-21T20:00:00.000Z",
  window_start: "2026-11-21T17:00:00.000Z",
  window_end: "2026-11-21T19:00:00.000Z",
};

function observation(id: string, occurredAt: string): TrustObservationV1 {
  return {
    schema: "TrustObservationV1",
    observation_id: id,
    event_id: `event:${id}`,
    kind: "execution",
    occurred_at: occurredAt,
    subject_binding: {
      schema: "SubjectBindingV1",
      subject: {
        schema: "TrustSubjectV1",
        primary: {
          scheme: "hcs14_uaid",
          value: "uaid:did:example.com:agents:test",
        },
        aliases: [],
      },
      role: "executor",
      method: "fixture",
      evidence_refs: ["fixture:binding"],
    },
    scope: {
      schema: "TrustScopeV1",
      network: {
        namespace: "hedera",
        id: "mainnet",
      },
    },
    evidence_refs: ["fixture:evidence"],
  };
}

function findings(id: string): readonly QualificationFindingV1[] {
  return [
    {
      schema: "QualificationFindingV1",
      observation_id: id,
      claim: "subject_binding",
      status: "pass",
      method: "fixture",
      evidence_refs: ["fixture:verification"],
    },
    {
      schema: "QualificationFindingV1",
      observation_id: id,
      claim: "observation_integrity",
      status: "pass",
      method: "fixture",
      evidence_refs: ["fixture:verification"],
    },
  ];
}

function build(
  declaration: PopulationDeclarationV1
) {
  const observations = [
    observation("obs-a", "2026-11-21T18:00:00.000Z"),
    observation("obs-b", "2026-11-21T18:30:00.000Z"),
  ];

  const lineage: EvidenceLineageV1 = {
    schema: "EvidenceLineageV1",
    relations: [
      {
        schema: "EvidenceLineageRelationV1",
        left_observation_id: "obs-a",
        right_observation_id: "obs-b",
        state: "proven_same",
        method: "fixture",
        evidence_refs: ["fixture:lineage"],
      },
    ],
  };

  const qualification = qualifyTrustObservationsV1(
    observations,
    lineage,
    [...findings("obs-a"), ...findings("obs-b")],
    POLICY
  );

  const population = buildPopulationStatementV1(
    observations,
    qualification,
    declaration
  );

  if (!population.ok) throw new Error(population.code);

  const snapshot = buildQualifiedEvidenceSnapshotV1({
    observations,
    lineage,
    policy: POLICY,
    qualification,
    population: population.population,
    window: WINDOW,
  });

  if (!snapshot.ok) throw new Error(snapshot.code);

  return snapshot.snapshot;
}

describe("Vera Anchor signal extraction", () => {
  it("extracts exact assurance signals from provider-complete evidence", () => {
    const snapshot = build({
      schema: "PopulationDeclarationV1",
      basis: "provider_complete",
      eligible_events: 100,
      observed_events: 98,
      method: "fixture",
      evidence_refs: ["fixture:population"],
    });

    const result = extractVeraAnchorSignalsV1(snapshot);

    expect(result).toEqual({
      ok: true,
      signal_snapshot: {
        schema: "VeraAnchorSignalSnapshotV1",
        source_snapshot_digest: snapshot.digest.hash,
        effective_at: WINDOW.effective_at,
        population_basis: "provider_complete",
        signals: [
          {
            id: "evidence.population_coverage",
            category: "assurance",
            status: "available",
            value: {
              kind: "ratio",
              numerator: 98,
              denominator: 100,
            },
            basis: "observed_events_over_eligible_events",
          },
          {
            id: "evidence.qualified_observation_ratio",
            category: "assurance",
            status: "available",
            value: {
              kind: "ratio",
              numerator: 2,
              denominator: 2,
            },
            basis: "qualified_observations_over_projected_observations",
          },
          {
            id: "evidence.qualified_equivalence_group_count",
            category: "diagnostic",
            status: "available",
            value: {
              kind: "count",
              value: 1,
            },
            basis: "proven_same_equivalence_groups",
          },
          {
            id: "evidence.collapsed_observation_count",
            category: "diagnostic",
            status: "available",
            value: {
              kind: "count",
              value: 1,
            },
            basis: "qualified_observations_minus_equivalence_groups",
          },
        ],
      },
    });
  });

  it("does not infer population coverage from a submitted sample", () => {
    const snapshot = build({
      schema: "PopulationDeclarationV1",
      basis: "submitted_sample",
      eligible_events: null,
      observed_events: 1,
      method: "fixture",
      evidence_refs: ["fixture:population"],
    });

    const result = extractVeraAnchorSignalsV1(snapshot);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.signal_snapshot.signals[0]).toEqual({
      id: "evidence.population_coverage",
      category: "assurance",
      status: "unavailable",
      reason_code: "POPULATION_NOT_COMPLETE",
    });
  });

  it("does not infer population coverage from unknown population", () => {
    const snapshot = build({
      schema: "PopulationDeclarationV1",
      basis: "unknown",
      eligible_events: null,
      observed_events: null,
      method: "fixture",
      evidence_refs: ["fixture:population"],
    });

    const result = extractVeraAnchorSignalsV1(snapshot);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.signal_snapshot.signals[0]).toMatchObject({
      status: "unavailable",
      reason_code: "POPULATION_NOT_COMPLETE",
    });
  });

  it("rejects a snapshot whose digest no longer matches its payload", () => {
    const snapshot = build({
      schema: "PopulationDeclarationV1",
      basis: "provider_complete",
      eligible_events: 1,
      observed_events: 1,
      method: "fixture",
      evidence_refs: ["fixture:population"],
    });

    const tampered = {
      ...snapshot,
      payload: {
        ...snapshot.payload,
        population: {
          ...snapshot.payload.population,
          qualified_observations: 1,
        },
      },
    };

    expect(extractVeraAnchorSignalsV1(tampered)).toEqual({
      ok: false,
      code: "SNAPSHOT_DIGEST_MISMATCH",
    });
  });
});