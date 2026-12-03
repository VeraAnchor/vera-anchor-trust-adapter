import { describe, expect, it } from "vitest";

import {
  scoreVeraAnchorTrustV1,
  type VeraAnchorSignalSnapshotV1,
  type VeraAnchorSignalV1,
  type VeraAnchorTrustConfigV1,
} from "../../src/index.js";

const QUALITY_SIGNAL_ID =
  "veraanchor.execution.operational_completion_ratio" as const;

function qualitySignal(
  numerator: number,
  denominator: number
): VeraAnchorSignalV1 {
  return {
    id: QUALITY_SIGNAL_ID,
    category: "quality",
    status: "ok",
    value: {
      kind: "ratio",
      numerator,
      denominator,
    },
    basis:
      "completed_terminal_groups_over_qualified_terminal_groups",
  };
}

function missingQualitySignal(): VeraAnchorSignalV1 {
  return {
    id: QUALITY_SIGNAL_ID,
    category: "quality",
    status: "missing",
    reason_code: "NO_QUALIFIED_TERMINAL_OUTCOMES",
  };
}

function signalSnapshot(
  signals: readonly VeraAnchorSignalV1[]
): VeraAnchorSignalSnapshotV1 {
  return {
    schema: "VeraAnchorSignalSnapshotV1",
    source_snapshot_digest: "a".repeat(128),
    effective_at: "2026-11-21T20:00:00.000Z",
    population_basis: "complete",
    signals,
  };
}

function config(
  overrides: Partial<VeraAnchorTrustConfigV1> = {}
): VeraAnchorTrustConfigV1 {
  return {
    schema: "VeraAnchorTrustConfigV1",
    config_id: "veraanchor.execution.v1",
    config_version: 1,
    components: [
      {
        component_id: "veraanchor.execution.completion",
        signal_id: QUALITY_SIGNAL_ID,
        normalization: "ratio_percent_v1",
        weight: 1,
        missing_behavior: "exclude",
      },
    ],
    ...overrides,
  };
}

describe("Vera Anchor trust scoring", () => {
  it("normalizes a qualified quality ratio deterministically", () => {
    const result = scoreVeraAnchorTrustV1(
      signalSnapshot([qualitySignal(2, 3)]),
      config()
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.result.status).toBe("scored");
    expect(result.result.score_basis_points).toBe(6667);
    expect(result.result.components).toEqual([
      {
        component_id: "veraanchor.execution.completion",
        signal_id: QUALITY_SIGNAL_ID,
        normalization: "ratio_percent_v1",
        weight: 1,
        missing_behavior: "exclude",
        signal_status: "ok",
        status: "scored",
        score_basis_points: 6667,
        contributes: true,
      },
    ]);
    expect(result.result.scoring_config.config_version).toBe(1);
    expect(result.result.scoring_config.digest.hash).toMatch(
      /^[0-9a-f]{128}$/
    );
    expect(result.result.signal_snapshot_digest.hash).toMatch(
      /^[0-9a-f]{128}$/
    );
    expect(result.result.digest.hash).toMatch(/^[0-9a-f]{128}$/);
  });

  it("produces the same result for identical inputs", () => {
    const snapshot = signalSnapshot([qualitySignal(7, 10)]);
    const scoringConfig = config();

    const first = scoreVeraAnchorTrustV1(snapshot, scoringConfig);
    const second = scoreVeraAnchorTrustV1(snapshot, scoringConfig);

    expect(first).toEqual(second);
  });

  it("binds the result to the scoring configuration version", () => {
    const snapshot = signalSnapshot([qualitySignal(1, 1)]);
    const first = scoreVeraAnchorTrustV1(snapshot, config());
    const second = scoreVeraAnchorTrustV1(
      snapshot,
      config({ config_version: 2 })
    );

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    expect(first.result.score_basis_points).toBe(
      second.result.score_basis_points
    );
    expect(first.result.scoring_config.digest.hash).not.toBe(
      second.result.scoring_config.digest.hash
    );
    expect(first.result.digest.hash).not.toBe(
      second.result.digest.hash
    );
  });

  it("returns unavailable when no quality signal is scorable", () => {
    const result = scoreVeraAnchorTrustV1(
      signalSnapshot([missingQualitySignal()]),
      config()
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.result.status).toBe("unavailable");
    expect(result.result.score_basis_points).toBeNull();
    expect(result.result.components).toEqual([
      {
        component_id: "veraanchor.execution.completion",
        signal_id: QUALITY_SIGNAL_ID,
        normalization: "ratio_percent_v1",
        weight: 1,
        missing_behavior: "exclude",
        signal_status: "missing",
        status: "missing",
        score_basis_points: null,
        contributes: false,
        reason_code: "NO_QUALIFIED_TERMINAL_OUTCOMES",
      },
    ]);
  });

  it("does not turn complete absence of evidence into a zero trust score", () => {
    const scoringConfig = config({
      components: [
        {
          component_id: "veraanchor.execution.completion",
          signal_id: QUALITY_SIGNAL_ID,
          normalization: "ratio_percent_v1",
          weight: 1,
          missing_behavior: "zero",
        },
      ],
    });

    const result = scoreVeraAnchorTrustV1(
      signalSnapshot([missingQualitySignal()]),
      scoringConfig
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.result.status).toBe("unavailable");
    expect(result.result.score_basis_points).toBeNull();
    expect(result.result.components[0]).toMatchObject({
      status: "missing",
      score_basis_points: 0,
      contributes: true,
    });
  });

  it("rejects assurance signals as numeric trust-score components", () => {
    const assuranceSignal: VeraAnchorSignalV1 = {
      id: "veraanchor.evidence.population_coverage",
      category: "assurance",
      status: "ok",
      value: {
        kind: "ratio",
        numerator: 10,
        denominator: 10,
      },
      basis: "observed_events_over_eligible_events",
    };

    const scoringConfig = config({
      components: [
        {
          component_id: "veraanchor.evidence.coverage",
          signal_id: "veraanchor.evidence.population_coverage",
          normalization: "ratio_percent_v1",
          weight: 1,
          missing_behavior: "exclude",
        },
      ],
    });

    expect(
      scoreVeraAnchorTrustV1(
        signalSnapshot([assuranceSignal]),
        scoringConfig
      )
    ).toEqual({
      ok: false,
      code: "SIGNAL_CATEGORY_MISMATCH",
      signal_id: "veraanchor.evidence.population_coverage",
    });
  });

  it("rejects duplicate signal influence in one scoring configuration", () => {
    const scoringConfig = config({
      components: [
        {
          component_id: "veraanchor.execution.completion.primary",
          signal_id: QUALITY_SIGNAL_ID,
          normalization: "ratio_percent_v1",
          weight: 1,
          missing_behavior: "exclude",
        },
        {
          component_id: "veraanchor.execution.completion.duplicate",
          signal_id: QUALITY_SIGNAL_ID,
          normalization: "ratio_percent_v1",
          weight: 1,
          missing_behavior: "exclude",
        },
      ],
    });

    expect(
      scoreVeraAnchorTrustV1(
        signalSnapshot([qualitySignal(1, 1)]),
        scoringConfig
      )
    ).toEqual({
      ok: false,
      code: "INVALID_CONFIG",
    });
  });

  it("rejects malformed quality ratios", () => {
    const malformed: VeraAnchorSignalV1 = {
      id: QUALITY_SIGNAL_ID,
      category: "quality",
      status: "ok",
      value: {
        kind: "ratio",
        numerator: 2,
        denominator: 1,
      },
      basis:
        "completed_terminal_groups_over_qualified_terminal_groups",
    };

    expect(
      scoreVeraAnchorTrustV1(
        signalSnapshot([malformed]),
        config()
      )
    ).toEqual({
      ok: false,
      code: "INVALID_SIGNAL_SNAPSHOT",
    });
  });
});