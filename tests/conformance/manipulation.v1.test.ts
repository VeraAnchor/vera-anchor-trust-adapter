import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  buildPopulationStatementV1,
  buildQualifiedEvidenceSnapshotV1,
  extractVeraAnchorSignalsV1,
  qualifyTrustObservationsV1,
  type EvidenceLineageRelationV1,
  type EvidenceLineageV1,
  type EvidenceQualificationPolicyV1,
  type ExecutionOutcomeStateV1,
  type PopulationBasisV1,
  type PopulationDeclarationV1,
  type QualificationFindingV1,
  type TrustEvaluationWindowV1,
  type TrustObservationV1,
} from "../../src/index.js";

type RatioExpectation =
  | Readonly<{
      status: "ok";
      numerator: number;
      denominator: number;
    }>
  | Readonly<{
      status: "missing";
      reason_code: string;
    }>;

type ObservationSpec = Readonly<{
  observation_id: string;
  event_id: string;
  occurred_at: string;
  outcome: ExecutionOutcomeStateV1;
}>;

type RelationSpec = Readonly<{
  left: string;
  right: string;
  state: EvidenceLineageRelationV1["state"];
}>;

type ManipulationCase = Readonly<{
  case_id: string;
  policy_requires_outcome: boolean;
  population: Readonly<{
    basis: PopulationBasisV1;
    eligible_events: number | null;
    observed_events: number | null;
  }>;
  observations: readonly ObservationSpec[];
  relations: readonly RelationSpec[];
  expected: Readonly<{
    equivalence_groups: number;
    collapsed_observations: number;
    population_coverage?: RatioExpectation;
    outcome_coverage?: RatioExpectation;
    operational_completion_ratio?: RatioExpectation;
    signal_error?: string;
  }>;
}>;

type ManipulationCorpus = Readonly<{
  schema: "VeraAnchorTrustManipulationCorpusV1";
  version: string;
  cases: readonly ManipulationCase[];
}>;

const corpus = JSON.parse(
  readFileSync(
    new URL("../../conformance/v1/manipulation-cases.json", import.meta.url),
    "utf8"
  )
) as ManipulationCorpus;

const WINDOW: TrustEvaluationWindowV1 = {
  schema: "TrustEvaluationWindowV1",
  effective_at: "2026-11-21T20:00:00.000Z",
  window_start: "2026-11-21T17:00:00.000Z",
  window_end: "2026-11-21T19:00:00.000Z",
};

function observation(spec: ObservationSpec): TrustObservationV1 {
  return {
    schema: "TrustObservationV1",
    observation_id: spec.observation_id,
    event_id: spec.event_id,
    kind: "execution",
    occurred_at: spec.occurred_at,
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
      state: spec.outcome,
      basis: "operational_lifecycle",
      evidence_refs: ["fixture:outcome"],
    },
    evidence_refs: ["fixture:evidence"],
  };
}

function findings(observationId: string): readonly QualificationFindingV1[] {
  return [
    {
      schema: "QualificationFindingV1",
      observation_id: observationId,
      claim: "subject_binding",
      status: "pass",
      method: "fixture",
      evidence_refs: ["fixture:verification"],
    },
    {
      schema: "QualificationFindingV1",
      observation_id: observationId,
      claim: "observation_integrity",
      status: "pass",
      method: "fixture",
      evidence_refs: ["fixture:verification"],
    },
    {
      schema: "QualificationFindingV1",
      observation_id: observationId,
      claim: "execution_outcome",
      status: "pass",
      method: "fixture",
      evidence_refs: ["fixture:verification"],
    },
  ];
}

function policy(testCase: ManipulationCase): EvidenceQualificationPolicyV1 {
  return {
    schema: "EvidenceQualificationPolicyV1",
    policy_id: "vera-anchor:execution-qualification",
    policy_version: testCase.policy_requires_outcome ? "2" : "1",
    allowed_observation_kinds: ["execution"],
    required_claims: testCase.policy_requires_outcome
      ? ["subject_binding", "observation_integrity", "execution_outcome"]
      : ["subject_binding", "observation_integrity"],
  };
}

function lineage(
  relations: readonly RelationSpec[]
): EvidenceLineageV1 {
  return {
    schema: "EvidenceLineageV1",
    relations: relations.map((relation) => ({
      schema: "EvidenceLineageRelationV1",
      left_observation_id: relation.left,
      right_observation_id: relation.right,
      state: relation.state,
      method: "fixture",
      evidence_refs: ["fixture:lineage"],
    })),
  };
}

function declaration(
  testCase: ManipulationCase
): PopulationDeclarationV1 {
  return {
    schema: "PopulationDeclarationV1",
    basis: testCase.population.basis,
    eligible_events: testCase.population.eligible_events,
    observed_events: testCase.population.observed_events,
    method: "fixture",
    evidence_refs: ["fixture:population"],
  };
}

function runCase(testCase: ManipulationCase, reverse = false) {
  const observationSpecs = reverse
    ? [...testCase.observations].reverse()
    : testCase.observations;

  const relationSpecs = reverse
    ? [...testCase.relations]
        .reverse()
        .map((relation) => ({
          ...relation,
          left: relation.right,
          right: relation.left,
        }))
    : testCase.relations;

  const observations = observationSpecs.map(observation);
  const evidenceLineage = lineage(relationSpecs);
  const qualificationPolicy = policy(testCase);

  const qualification = qualifyTrustObservationsV1(
    observations,
    evidenceLineage,
    observations.flatMap((item) => findings(item.observation_id)),
    qualificationPolicy
  );

  if (!qualification.ok) {
    throw new Error(
      `${testCase.case_id}: qualification failed with ${qualification.code}`
    );
  }

  const population = buildPopulationStatementV1(
    observations,
    qualification,
    declaration(testCase)
  );

  if (!population.ok) {
    throw new Error(
      `${testCase.case_id}: population failed with ${population.code}`
    );
  }

  const snapshot = buildQualifiedEvidenceSnapshotV1({
    observations,
    lineage: evidenceLineage,
    policy: qualificationPolicy,
    qualification,
    population: population.population,
    window: WINDOW,
  });

  if (!snapshot.ok) {
    throw new Error(
      `${testCase.case_id}: snapshot failed with ${snapshot.code}`
    );
  }

  return {
    qualification,
    population: population.population,
    snapshot: snapshot.snapshot,
    signals: extractVeraAnchorSignalsV1(snapshot.snapshot),
  };
}

function expectedSignal(
  result: ReturnType<typeof runCase>["signals"],
  id: string,
  expected: RatioExpectation
): void {
  expect(result.ok).toBe(true);
  if (!result.ok) return;

  const signal = result.signal_snapshot.signals.find(
    (item) => item.id === id
  );

  expect(signal).toBeDefined();

  if (expected.status === "missing") {
    expect(signal).toMatchObject({
      id,
      status: "missing",
      reason_code: expected.reason_code,
    });
    return;
  }

  expect(signal).toMatchObject({
    id,
    status: "ok",
    value: {
      kind: "ratio",
      numerator: expected.numerator,
      denominator: expected.denominator,
    },
  });
}

function caseById(caseId: string): ManipulationCase {
  const testCase = corpus.cases.find((item) => item.case_id === caseId);

  if (!testCase) {
    throw new Error(`Missing conformance case: ${caseId}`);
  }

  return testCase;
}

describe("trust manipulation conformance v1", () => {
  it("has a stable corpus identity and unique case ids", () => {
    expect(corpus.schema).toBe("VeraAnchorTrustManipulationCorpusV1");
    expect(corpus.version).toBe("1.0.0");
    expect(new Set(corpus.cases.map((item) => item.case_id)).size).toBe(
      corpus.cases.length
    );
  });

  for (const testCase of corpus.cases) {
    it(testCase.case_id, () => {
      const result = runCase(testCase);

      expect(result.population.qualified_equivalence_groups).toBe(
        testCase.expected.equivalence_groups
      );
      expect(result.population.collapsed_observations).toBe(
        testCase.expected.collapsed_observations
      );

      if (testCase.expected.signal_error) {
        expect(result.signals).toEqual({
          ok: false,
          code: testCase.expected.signal_error,
        });
        return;
      }

      if (testCase.expected.population_coverage) {
        expectedSignal(
          result.signals,
          "veraanchor.evidence.population_coverage",
          testCase.expected.population_coverage
        );
      }

      if (testCase.expected.outcome_coverage) {
        expectedSignal(
          result.signals,
          "veraanchor.execution.outcome_coverage",
          testCase.expected.outcome_coverage
        );
      }

      if (testCase.expected.operational_completion_ratio) {
        expectedSignal(
          result.signals,
          "veraanchor.execution.operational_completion_ratio",
          testCase.expected.operational_completion_ratio
        );
      }
    });
  }

  it("does not improve operational quality through duplicate representations", () => {
    const baseline = runCase(caseById("single-completed-baseline"));
    const duplicated = runCase(
      caseById("duplicate-completed-proven-same")
    );

    expect(baseline.signals.ok).toBe(true);
    expect(duplicated.signals.ok).toBe(true);
    if (!baseline.signals.ok || !duplicated.signals.ok) return;

    const baselineQuality = baseline.signals.signal_snapshot.signals.find(
      (item) =>
        item.id ===
        "veraanchor.execution.operational_completion_ratio"
    );

    const duplicatedQuality =
      duplicated.signals.signal_snapshot.signals.find(
        (item) =>
          item.id ===
          "veraanchor.execution.operational_completion_ratio"
      );

    expect(duplicatedQuality).toEqual(baselineQuality);
    expect(duplicated.population.qualified_equivalence_groups).toBe(1);
    expect(duplicated.population.collapsed_observations).toBe(2);
  });

  it("is deterministic across observation and lineage ordering", () => {
    const testCase = caseById("duplicate-completed-proven-same");
    const first = runCase(testCase);
    const second = runCase(testCase, true);

    expect(first.snapshot.digest.hash).toBe(second.snapshot.digest.hash);
    expect(first.snapshot).toEqual(second.snapshot);
    expect(first.signals).toEqual(second.signals);
  });

  it("keeps perfect submitted quality separate from population assurance", () => {
    const submitted = runCase(caseById("submitted-success-sample"));

    expect(submitted.signals.ok).toBe(true);
    if (!submitted.signals.ok) return;

    const coverage = submitted.signals.signal_snapshot.signals.find(
      (item) =>
        item.id === "veraanchor.evidence.population_coverage"
    );

    const quality = submitted.signals.signal_snapshot.signals.find(
      (item) =>
        item.id ===
        "veraanchor.execution.operational_completion_ratio"
    );

    expect(coverage).toMatchObject({
      status: "missing",
      reason_code: "POPULATION_NOT_COMPLETE",
    });

    expect(quality).toMatchObject({
      status: "ok",
      value: {
        kind: "ratio",
        numerator: 1,
        denominator: 1,
      },
    });
  });
});