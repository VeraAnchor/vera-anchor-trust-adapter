import { describe, expect, it } from "vitest";

import {
  buildPopulationStatementV1,
  buildQualifiedEvidenceSnapshotV1,
  extractVeraAnchorSignalsV1,
  qualifyTrustObservationsV1,
  type EvidenceLineageV1,
  type EvidenceQualificationPolicyV1,
  type ExecutionOutcomeStateV1,
  type PopulationDeclarationV1,
  type QualificationFindingV1,
  type TrustEvaluationWindowV1,
  type TrustObservationV1,
} from "../../src/index.js";

const POLICY: EvidenceQualificationPolicyV1 = {
  schema: "EvidenceQualificationPolicyV1",
  policy_id: "vera-anchor:execution-qualification",
  policy_version: "2",
  allowed_observation_kinds: ["execution"],
  required_claims: [
    "subject_binding",
    "observation_integrity",
    "execution_outcome",
  ],
};

const WINDOW: TrustEvaluationWindowV1 = {
  schema: "TrustEvaluationWindowV1",
  effective_at: "2026-11-21T20:00:00.000Z",
  window_start: "2026-11-21T17:00:00.000Z",
  window_end: "2026-11-21T19:00:00.000Z",
};

function observation(
  id: string,
  occurredAt: string,
  outcome: ExecutionOutcomeStateV1 = "completed"
): TrustObservationV1 {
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
    outcome: {
      schema: "ExecutionOutcomeV1",
      state: outcome,
      basis: "operational_lifecycle",
      evidence_refs: ["fixture:outcome"],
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
    {
      schema: "QualificationFindingV1",
      observation_id: id,
      claim: "execution_outcome",
      status: "pass",
      method: "fixture",
      evidence_refs: ["fixture:verification"],
    },
  ];
}

function build(
  declaration: PopulationDeclarationV1,
  outcomes: readonly ExecutionOutcomeStateV1[] = [
    "completed",
    "completed",
  ],
  provenSame = true,
  policy: EvidenceQualificationPolicyV1 = POLICY
) {
  const observations = outcomes.map((outcome, index) =>
    observation(
      `obs-${String.fromCharCode(97 + index)}`,
      `2026-11-21T18:${String(index * 10).padStart(2, "0")}:00.000Z`,
      outcome
    )
  );

  const lineage: EvidenceLineageV1 = {
    schema: "EvidenceLineageV1",
    relations:
      provenSame && observations.length === 2
        ? [
            {
              schema: "EvidenceLineageRelationV1",
              left_observation_id: observations[0]!.observation_id,
              right_observation_id: observations[1]!.observation_id,
              state: "proven_same",
              method: "fixture",
              evidence_refs: ["fixture:lineage"],
            },
          ]
        : [],
  };

  const qualification = qualifyTrustObservationsV1(
    observations,
    lineage,
    observations.flatMap((item) => findings(item.observation_id)),
    policy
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
    policy,
    qualification,
    population: population.population,
    window: WINDOW,
  });

  if (!snapshot.ok) throw new Error(snapshot.code);

  return snapshot.snapshot;
}

describe("Vera Anchor signal extraction", () => {
  it("extracts quality and assurance signals from provider-complete evidence", () => {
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
            id: "veraanchor.evidence.population_coverage",
            category: "assurance",
            status: "ok",
            value: {
              kind: "ratio",
              numerator: 98,
              denominator: 100,
            },
            basis: "observed_events_over_eligible_events",
          },
          {
            id: "veraanchor.evidence.qualified_observation_ratio",
            category: "assurance",
            status: "ok",
            value: {
              kind: "ratio",
              numerator: 2,
              denominator: 2,
            },
            basis: "qualified_observations_over_projected_observations",
          },
          {
            id: "veraanchor.execution.outcome_coverage",
            category: "assurance",
            status: "ok",
            value: {
              kind: "ratio",
              numerator: 1,
              denominator: 1,
            },
            basis:
              "outcome_qualified_terminal_groups_over_qualified_equivalence_groups",
          },
          {
            id: "veraanchor.execution.operational_completion_ratio",
            category: "quality",
            status: "ok",
            value: {
              kind: "ratio",
              numerator: 1,
              denominator: 1,
            },
            basis:
              "completed_terminal_groups_over_qualified_terminal_groups",
          },
          {
            id: "veraanchor.evidence.qualified_equivalence_group_count",
            category: "diagnostic",
            status: "ok",
            value: {
              kind: "count",
              value: 1,
            },
            basis: "proven_same_equivalence_groups",
          },
          {
            id: "veraanchor.evidence.collapsed_observation_count",
            category: "diagnostic",
            status: "ok",
            value: {
              kind: "count",
              value: 1,
            },
            basis:
              "qualified_observations_minus_equivalence_groups",
          },
        ],
      },
    });
  });

  it("counts failed execution outcomes against operational completion", () => {
    const snapshot = build(
      {
        schema: "PopulationDeclarationV1",
        basis: "provider_complete",
        eligible_events: 2,
        observed_events: 2,
        method: "fixture",
        evidence_refs: ["fixture:population"],
      },
      ["completed", "failed"],
      false
    );

    const result = extractVeraAnchorSignalsV1(snapshot);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.signal_snapshot.signals[2]).toMatchObject({
      id: "veraanchor.execution.outcome_coverage",
      status: "ok",
      value: {
        kind: "ratio",
        numerator: 2,
        denominator: 2,
      },
    });
    expect(result.signal_snapshot.signals[3]).toMatchObject({
      id: "veraanchor.execution.operational_completion_ratio",
      status: "ok",
      value: {
        kind: "ratio",
        numerator: 1,
        denominator: 2,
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
      id: "veraanchor.evidence.population_coverage",
      category: "assurance",
      status: "missing",
      reason_code: "POPULATION_NOT_COMPLETE",
    });
  });

  it("does not score outcomes that were not explicitly qualified", () => {
    const policy: EvidenceQualificationPolicyV1 = {
      ...POLICY,
      policy_version: "1",
      required_claims: [
        "subject_binding",
        "observation_integrity",
      ],
    };

    const snapshot = build(
      {
        schema: "PopulationDeclarationV1",
        basis: "submitted_sample",
        eligible_events: null,
        observed_events: 2,
        method: "fixture",
        evidence_refs: ["fixture:population"],
      },
      ["completed", "completed"],
      false,
      policy
    );

    const result = extractVeraAnchorSignalsV1(snapshot);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.signal_snapshot.signals[2]).toMatchObject({
      id: "veraanchor.execution.outcome_coverage",
      status: "ok",
      value: {
        kind: "ratio",
        numerator: 0,
        denominator: 2,
      },
    });
    expect(result.signal_snapshot.signals[3]).toEqual({
      id: "veraanchor.execution.operational_completion_ratio",
      category: "quality",
      status: "missing",
      reason_code: "NO_QUALIFIED_TERMINAL_OUTCOMES",
    });
  });

  it("fails closed on conflicting qualified outcomes for the same event", () => {
    const snapshot = build(
      {
        schema: "PopulationDeclarationV1",
        basis: "provider_complete",
        eligible_events: 1,
        observed_events: 1,
        method: "fixture",
        evidence_refs: ["fixture:population"],
      },
      ["completed", "failed"],
      true
    );

    expect(extractVeraAnchorSignalsV1(snapshot)).toEqual({
      ok: false,
      code: "CONFLICTING_EQUIVALENT_OUTCOMES",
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