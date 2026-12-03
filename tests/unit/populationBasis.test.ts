import { describe, expect, it } from "vitest";

import {
  buildPopulationStatementV1,
  buildQualifiedEvidenceSnapshotV1,
  extractVeraAnchorSignalsV1,
  qualifyTrustObservationsV1,
  type EvidenceLineageV1,
  type EvidenceQualificationPolicyV1,
  type PopulationBasisV1,
  type PopulationDeclarationV1,
  type QualificationFindingV1,
  type TrustEvaluationWindowV1,
  type TrustObservationV1,
} from "../../src/index.js";

const POLICY: EvidenceQualificationPolicyV1 = {
  schema: "EvidenceQualificationPolicyV1",
  policy_id: "fixture:qualification",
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

function observation(id: string): TrustObservationV1 {
  return {
    schema: "TrustObservationV1",
    observation_id: id,
    event_id: `event:${id}`,
    kind: "execution",
    occurred_at: "2026-11-21T18:00:00.000Z",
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

function declaration(
  basis: PopulationBasisV1,
  eligibleEvents: number | null,
  observedEvents: number | null
): PopulationDeclarationV1 {
  return {
    schema: "PopulationDeclarationV1",
    basis,
    eligible_events: eligibleEvents,
    observed_events: observedEvents,
    method: "fixture",
    evidence_refs: ["fixture:population"],
  };
}

function qualificationFor(observations: readonly TrustObservationV1[]) {
  const lineage: EvidenceLineageV1 = {
    schema: "EvidenceLineageV1",
    relations: [],
  };

  const qualification = qualifyTrustObservationsV1(
    observations,
    lineage,
    observations.flatMap((item) => findings(item.observation_id)),
    POLICY
  );

  if (!qualification.ok) throw new Error(qualification.code);

  return { lineage, qualification };
}

function signalsFor(
  basis: PopulationBasisV1,
  eligibleEvents: number | null,
  observedEvents: number | null
) {
  const observations = [observation("obs-a")];
  const { lineage, qualification } = qualificationFor(observations);

  const population = buildPopulationStatementV1(
    observations,
    qualification,
    declaration(basis, eligibleEvents, observedEvents)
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

  return extractVeraAnchorSignalsV1(snapshot.snapshot);
}

describe("population basis semantics", () => {
  it("accepts an authoritative complete population", () => {
    const result = signalsFor("complete", 1, 1);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.signal_snapshot.population_basis).toBe("complete");
    expect(result.signal_snapshot.signals[0]).toEqual({
      id: "veraanchor.evidence.population_coverage",
      category: "assurance",
      status: "ok",
      value: {
        kind: "ratio",
        numerator: 1,
        denominator: 1,
      },
      basis: "observed_events_over_eligible_events",
    });
  });

  it("rejects incomplete counts declared as complete", () => {
    const observations = [observation("obs-a")];
    const { qualification } = qualificationFor(observations);

    expect(
      buildPopulationStatementV1(
        observations,
        qualification,
        declaration("complete", 2, 1)
      )
    ).toEqual({
      ok: false,
      code: "INVALID_POPULATION_DECLARATION",
    });
  });

  it("preserves provider-complete partial coverage semantics", () => {
    const result = signalsFor("provider_complete", 4, 3);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.signal_snapshot.signals[0]).toMatchObject({
      id: "veraanchor.evidence.population_coverage",
      status: "ok",
      value: {
        kind: "ratio",
        numerator: 3,
        denominator: 4,
      },
    });
  });

  it("keeps a discovered public subset separate from complete coverage", () => {
    const result = signalsFor("discovered_public", null, 1);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.signal_snapshot.population_basis).toBe(
      "discovered_public"
    );
    expect(result.signal_snapshot.signals[0]).toEqual({
      id: "veraanchor.evidence.population_coverage",
      category: "assurance",
      status: "missing",
      reason_code: "POPULATION_NOT_COMPLETE",
    });
  });

  it("rejects an eligible denominator for a discovered public subset", () => {
    const observations = [observation("obs-a")];
    const { qualification } = qualificationFor(observations);

    expect(
      buildPopulationStatementV1(
        observations,
        qualification,
        declaration("discovered_public", 1, 1)
      )
    ).toEqual({
      ok: false,
      code: "INVALID_POPULATION_DECLARATION",
    });
  });

  it("keeps submitted samples non-complete even with perfect observed quality", () => {
    const result = signalsFor("submitted_sample", null, 1);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.signal_snapshot.signals[0]).toMatchObject({
      id: "veraanchor.evidence.population_coverage",
      status: "missing",
      reason_code: "POPULATION_NOT_COMPLETE",
    });
  });

  it("keeps an unknown population explicitly unknown", () => {
    const result = signalsFor("unknown", null, null);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.signal_snapshot.population_basis).toBe("unknown");
    expect(result.signal_snapshot.signals[0]).toMatchObject({
      id: "veraanchor.evidence.population_coverage",
      status: "missing",
      reason_code: "POPULATION_NOT_COMPLETE",
    });
  });
});