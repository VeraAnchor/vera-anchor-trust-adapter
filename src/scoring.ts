// ============================================================================
// File: src/scoring.ts
// Purpose:
//   Deterministically score qualified quality signals under versioned policy.
// ============================================================================

import { computeDomainSeparatedSha3_512V1 } from "./canonical.js";
import type {
  VeraAnchorSignalIdV1,
  VeraAnchorSignalMissingReasonV1,
  VeraAnchorSignalSnapshotV1,
  VeraAnchorSignalV1,
} from "./signals.js";
import type { TrustDigestV1 } from "./snapshot.js";

export const VERA_ANCHOR_TRUST_CONFIG_DOMAIN_SEPARATOR_V1 =
  "vera-anchor:trust-config:v1";

export const VERA_ANCHOR_SIGNAL_SNAPSHOT_DOMAIN_SEPARATOR_V1 =
  "vera-anchor:signal-snapshot:v1";

export const VERA_ANCHOR_TRUST_RESULT_DOMAIN_SEPARATOR_V1 =
  "vera-anchor:trust-result:v1";

export const VERA_ANCHOR_SCORE_BASIS_POINTS_MAX_V1 = 10_000;
export const MAX_SCORING_COMPONENTS_V1 = 256;
export const MAX_SCORING_WEIGHT_V1 = 1_000_000;

export type VeraAnchorScoreNormalizationV1 = "ratio_percent_v1";

export type VeraAnchorScoreMissingBehaviorV1 = "exclude" | "zero";

export type VeraAnchorScoringComponentConfigV1 = Readonly<{
  component_id: string;
  signal_id: VeraAnchorSignalIdV1;
  normalization: VeraAnchorScoreNormalizationV1;
  weight: number;
  missing_behavior: VeraAnchorScoreMissingBehaviorV1;
}>;

export type VeraAnchorTrustConfigV1 = Readonly<{
  schema: "VeraAnchorTrustConfigV1";
  config_id: string;
  config_version: number;
  components: readonly VeraAnchorScoringComponentConfigV1[];
}>;

export type VeraAnchorTrustComponentMissingReasonV1 =
  | VeraAnchorSignalMissingReasonV1
  | "SIGNAL_NOT_PRESENT";

export type VeraAnchorTrustComponentResultV1 =
  | Readonly<{
      component_id: string;
      signal_id: VeraAnchorSignalIdV1;
      normalization: VeraAnchorScoreNormalizationV1;
      weight: number;
      missing_behavior: VeraAnchorScoreMissingBehaviorV1;
      signal_status: "ok";
      status: "scored";
      score_basis_points: number;
      contributes: boolean;
    }>
  | Readonly<{
      component_id: string;
      signal_id: VeraAnchorSignalIdV1;
      normalization: VeraAnchorScoreNormalizationV1;
      weight: number;
      missing_behavior: VeraAnchorScoreMissingBehaviorV1;
      signal_status: "missing" | "absent";
      status: "missing";
      score_basis_points: number | null;
      contributes: boolean;
      reason_code: VeraAnchorTrustComponentMissingReasonV1;
    }>;

export type VeraAnchorTrustResultV1 = Readonly<{
  schema: "VeraAnchorTrustResultV1";
  source_snapshot_digest: string;
  signal_snapshot_digest: TrustDigestV1;
  effective_at: string;
  scoring_config: Readonly<{
    config_id: string;
    config_version: number;
    digest: TrustDigestV1;
  }>;
  status: "scored" | "unavailable";
  score_basis_points: number | null;
  components: readonly VeraAnchorTrustComponentResultV1[];
  digest: TrustDigestV1;
}>;

export type VeraAnchorTrustScoringFailureCodeV1 =
  | "INVALID_SIGNAL_SNAPSHOT"
  | "INVALID_CONFIG"
  | "SIGNAL_CATEGORY_MISMATCH"
  | "SIGNAL_TYPE_MISMATCH"
  | "CANONICALIZATION_FAILED";

export type VeraAnchorTrustScoringResultV1 =
  | Readonly<{
      ok: true;
      result: VeraAnchorTrustResultV1;
    }>
  | Readonly<{
      ok: false;
      code: VeraAnchorTrustScoringFailureCodeV1;
      signal_id?: string;
    }>;

const ID_RE = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;
const TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const MISSING_REASONS = new Set<VeraAnchorSignalMissingReasonV1>([
  "POPULATION_NOT_COMPLETE",
  "ELIGIBLE_POPULATION_EMPTY",
  "NO_QUALIFIED_EQUIVALENCE_GROUPS",
  "NO_QUALIFIED_TERMINAL_OUTCOMES",
]);

function validDigest(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{128}$/.test(value);
}

function validId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value === value.trim() &&
    ID_RE.test(value)
  );
}

function validTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !TIMESTAMP_RE.test(value)) return false;

  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value;
}

function safeCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function validSignal(signal: VeraAnchorSignalV1): boolean {
  if (
    !validId(signal.id) ||
    (signal.category !== "quality" &&
      signal.category !== "assurance" &&
      signal.category !== "diagnostic")
  ) {
    return false;
  }

  if (signal.status === "missing") {
    return MISSING_REASONS.has(signal.reason_code);
  }

  if (
    signal.status !== "ok" ||
    typeof signal.basis !== "string" ||
    !signal.basis.trim()
  ) {
    return false;
  }

  if (signal.value.kind === "count") {
    return safeCount(signal.value.value);
  }

  return (
    signal.value.kind === "ratio" &&
    safeCount(signal.value.numerator) &&
    safeCount(signal.value.denominator) &&
    signal.value.denominator > 0 &&
    signal.value.numerator <= signal.value.denominator
  );
}

function validSignalSnapshot(
  snapshot: VeraAnchorSignalSnapshotV1
): boolean {
  if (
    snapshot.schema !== "VeraAnchorSignalSnapshotV1" ||
    !validDigest(snapshot.source_snapshot_digest) ||
    !validTimestamp(snapshot.effective_at) ||
    (snapshot.population_basis !== "complete" &&
      snapshot.population_basis !== "provider_complete" &&
      snapshot.population_basis !== "submitted_sample" &&
      snapshot.population_basis !== "discovered_public" &&
      snapshot.population_basis !== "unknown") ||
    !Array.isArray(snapshot.signals)
  ) {
    return false;
  }

  const ids = new Set<string>();

  for (const signal of snapshot.signals) {
    if (!validSignal(signal) || ids.has(signal.id)) return false;
    ids.add(signal.id);
  }

  return true;
}

function normalizeConfig(
  config: VeraAnchorTrustConfigV1
): VeraAnchorTrustConfigV1 | null {
  if (
    config.schema !== "VeraAnchorTrustConfigV1" ||
    !validId(config.config_id) ||
    !Number.isSafeInteger(config.config_version) ||
    config.config_version <= 0 ||
    !Array.isArray(config.components) ||
    config.components.length === 0 ||
    config.components.length > MAX_SCORING_COMPONENTS_V1
  ) {
    return null;
  }

  const componentIds = new Set<string>();
  const signalIds = new Set<string>();
  const components: VeraAnchorScoringComponentConfigV1[] = [];
  let positiveWeight = false;

  for (const component of config.components) {
    if (
      !validId(component.component_id) ||
      !validId(component.signal_id) ||
      component.normalization !== "ratio_percent_v1" ||
      (component.missing_behavior !== "exclude" &&
        component.missing_behavior !== "zero") ||
      !Number.isSafeInteger(component.weight) ||
      component.weight < 0 ||
      component.weight > MAX_SCORING_WEIGHT_V1 ||
      componentIds.has(component.component_id) ||
      signalIds.has(component.signal_id)
    ) {
      return null;
    }

    componentIds.add(component.component_id);
    signalIds.add(component.signal_id);

    if (component.weight > 0) positiveWeight = true;

    components.push({
      component_id: component.component_id,
      signal_id: component.signal_id,
      normalization: component.normalization,
      weight: component.weight,
      missing_behavior: component.missing_behavior,
    });
  }

  if (!positiveWeight) return null;

  components.sort((left, right) =>
    left.component_id < right.component_id
      ? -1
      : left.component_id > right.component_id
        ? 1
        : 0
  );

  return {
    schema: "VeraAnchorTrustConfigV1",
    config_id: config.config_id,
    config_version: config.config_version,
    components,
  };
}

function digest(domainSeparator: string, value: unknown): TrustDigestV1 {
  return {
    canonicalization: "RFC8785-JCS",
    digest_algorithm: "SHA3-512",
    domain_separator: domainSeparator,
    hash: computeDomainSeparatedSha3_512V1(domainSeparator, value),
  };
}

function ratioToBasisPoints(
  numerator: number,
  denominator: number
): number {
  const n = BigInt(numerator);
  const d = BigInt(denominator);
  const scale = BigInt(VERA_ANCHOR_SCORE_BASIS_POINTS_MAX_V1);

  return Number((n * scale + d / 2n) / d);
}

function weightedMeanBasisPoints(
  components: readonly VeraAnchorTrustComponentResultV1[]
): number | null {
  let numerator = 0n;
  let denominator = 0n;

  for (const component of components) {
    if (
      !component.contributes ||
      component.score_basis_points === null ||
      component.weight === 0
    ) {
      continue;
    }

    numerator +=
      BigInt(component.score_basis_points) * BigInt(component.weight);
    denominator += BigInt(component.weight);
  }

  if (denominator === 0n) return null;

  return Number((numerator + denominator / 2n) / denominator);
}

export function scoreVeraAnchorTrustV1(
  signalSnapshot: VeraAnchorSignalSnapshotV1,
  config: VeraAnchorTrustConfigV1
): VeraAnchorTrustScoringResultV1 {
  if (!validSignalSnapshot(signalSnapshot)) {
    return { ok: false, code: "INVALID_SIGNAL_SNAPSHOT" };
  }

  const normalizedConfig = normalizeConfig(config);
  if (!normalizedConfig) {
    return { ok: false, code: "INVALID_CONFIG" };
  }

  const signals = new Map(
    signalSnapshot.signals.map((signal) => [signal.id, signal])
  );

  const components: VeraAnchorTrustComponentResultV1[] = [];
  let hasObservedContribution = false;

  for (const component of normalizedConfig.components) {
    const signal = signals.get(component.signal_id);

    if (!signal || signal.status === "missing") {
      const zero =
        component.missing_behavior === "zero" && component.weight > 0;

      components.push({
        component_id: component.component_id,
        signal_id: component.signal_id,
        normalization: component.normalization,
        weight: component.weight,
        missing_behavior: component.missing_behavior,
        signal_status: signal ? "missing" : "absent",
        status: "missing",
        score_basis_points: zero ? 0 : null,
        contributes: zero,
        reason_code: signal?.reason_code ?? "SIGNAL_NOT_PRESENT",
      });
      continue;
    }

    if (signal.category !== "quality") {
      return {
        ok: false,
        code: "SIGNAL_CATEGORY_MISMATCH",
        signal_id: signal.id,
      };
    }

    if (signal.value.kind !== "ratio") {
      return {
        ok: false,
        code: "SIGNAL_TYPE_MISMATCH",
        signal_id: signal.id,
      };
    }

    const scoreBasisPoints = ratioToBasisPoints(
      signal.value.numerator,
      signal.value.denominator
    );
    const contributes = component.weight > 0;

    if (contributes) hasObservedContribution = true;

    components.push({
      component_id: component.component_id,
      signal_id: component.signal_id,
      normalization: component.normalization,
      weight: component.weight,
      missing_behavior: component.missing_behavior,
      signal_status: "ok",
      status: "scored",
      score_basis_points: scoreBasisPoints,
      contributes,
    });
  }

  const scoreBasisPoints = hasObservedContribution
    ? weightedMeanBasisPoints(components)
    : null;

  const status: VeraAnchorTrustResultV1["status"] =
    scoreBasisPoints === null ? "unavailable" : "scored";

  try {
    const configDigest = digest(
      VERA_ANCHOR_TRUST_CONFIG_DOMAIN_SEPARATOR_V1,
      normalizedConfig
    );

    const signalSnapshotDigest = digest(
      VERA_ANCHOR_SIGNAL_SNAPSHOT_DOMAIN_SEPARATOR_V1,
      signalSnapshot
    );

    const resultPayload: Omit<VeraAnchorTrustResultV1, "digest"> = {
      schema: "VeraAnchorTrustResultV1",
      source_snapshot_digest: signalSnapshot.source_snapshot_digest,
      signal_snapshot_digest: signalSnapshotDigest,
      effective_at: signalSnapshot.effective_at,
      scoring_config: {
        config_id: normalizedConfig.config_id,
        config_version: normalizedConfig.config_version,
        digest: configDigest,
      },
      status,
      score_basis_points: scoreBasisPoints,
      components,
    };

    return {
      ok: true,
      result: {
        ...resultPayload,
        digest: digest(
          VERA_ANCHOR_TRUST_RESULT_DOMAIN_SEPARATOR_V1,
          resultPayload
        ),
      },
    };
  } catch {
    return { ok: false, code: "CANONICALIZATION_FAILED" };
  }
}