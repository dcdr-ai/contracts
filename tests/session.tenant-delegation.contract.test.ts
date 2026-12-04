import { createHmac, randomBytes, timingSafeEqual } from "crypto";

import {
  CapabilityKey,
  DCDR_INTERNAL_TENANT_CID,
  DCDR_MANAGED_SERVICE_TOKEN_AID,
  DCDR_TENANT_DELEGATION_AID_PREFIX,
  DCDR_TENANT_DELEGATION_GRANT_PATH_TEMPLATE,
  DcdrSessionKeyring,
  DcdrSessionToken,
  DcdrTenantDelegationErrorCode,
  DcdrTenantDelegationMintOptions,
  DcdrTenantDelegationPurpose,
  DcdrTenantDelegationRefusalReason,
  DcdrTenantDelegationRoute,
  ExecutionLogEvent,
  ExecutionReport,
  ExecutionStatus,
  HmacDeps,
  TenantDelegationGrantStatusResponse,
  buildDcdrTenantDelegationGrantPath,
  isDcdrTenantDelegationAid,
  isDcdrWorkflowRunSessionAid,
  mintDcdrTenantDelegationToken,
  parseDcdrTenantDelegationPurpose,
} from "../index";

/** Node HMAC implementation, as the backend and the runtime inject it. */
const deps: HmacDeps = {
  createHmac: (alg, key) => createHmac(alg, key),
  timingSafeEqual: (a, b) => timingSafeEqual(Buffer.from(a), Buffer.from(b)),
};

const DELEGATION_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

/**
 * A throwaway customer keyring for tests: never a real key.
 *
 * @returns Keyring with one active key.
 */
function testKeyring(): DcdrSessionKeyring {
  return { activeKeyId: "k1", keys: { k1: randomBytes(32).toString("hex") } };
}

/**
 * Valid mint options, with overrides.
 *
 * @param overrides Options to change.
 * @returns Options.
 */
function mintOptions(overrides: Partial<DcdrTenantDelegationMintOptions> = {}): DcdrTenantDelegationMintOptions {
  return {
    delegationId: DELEGATION_ID,
    cid: "tenant-acme",
    purpose: DcdrTenantDelegationPurpose.AI_QC_JUDGE,
    intents: ["AI_OUTPUT_QC_JUDGE"],
    ttlMs: 300_000,
    nowMs: Date.now(),
    ...overrides,
  };
}

describe("session.contract tenant delegation sessions (v3.30.0)", () => {
  it("pins the wire-level values both sides compare against", () => {
    expect(DCDR_TENANT_DELEGATION_AID_PREFIX).toBe("delegated_");
    expect(DCDR_TENANT_DELEGATION_GRANT_PATH_TEMPLATE).toBe("/api/dcdr/tenants_delegations/:delegationId/grant");
    expect(Object.values(DcdrTenantDelegationPurpose)).toEqual(["AI_QC_JUDGE", "DATASET_RUN", "INTENT_TEST", "REGULATORY_CLASSIFIER"]);
    expect(Object.values(DcdrTenantDelegationRoute)).toEqual(["RUN", "STREAM", "DRY_RUN", "EVAL"]);
    expect(Object.values(DcdrTenantDelegationErrorCode)).toEqual(["DELEGATION_ROUTE_FORBIDDEN", "DELEGATION_REFUSED"]);
    expect(Object.values(DcdrTenantDelegationRefusalReason)).toEqual([
      "CHECK_UNAVAILABLE",
      "CHECK_FAILED",
      "NOT_FOUND",
      "NOT_ACTIVE",
      "CUSTOMER_MISMATCH",
      "PURPOSE_MISMATCH",
      "DELEGATION_MISMATCH",
      "INTENT_NOT_ALLOWED",
      "ROUTE_NOT_ALLOWED",
    ]);
    expect(CapabilityKey.TENANT_DELEGATION_SESSIONS).toBe("TENANT_DELEGATION_SESSIONS");
  });

  it("recognises the prefix plus a known purpose, exactly", () => {
    for (const purpose of Object.values(DcdrTenantDelegationPurpose)) {
      expect(isDcdrTenantDelegationAid(`delegated_${purpose}`)).toBe(true);
      expect(parseDcdrTenantDelegationPurpose(`delegated_${purpose}`)).toBe(purpose);
    }
    for (const aid of ["delegated_", "delegated_ai_qc_judge", "delegated_UNKNOWN", " delegated_AI_QC_JUDGE", "delegated_AI_QC_JUDGE ", "Delegated_AI_QC_JUDGE", "xdelegated_DATASET_RUN", "", null, undefined]) {
      expect(isDcdrTenantDelegationAid(aid)).toBe(false);
      expect(parseDcdrTenantDelegationPurpose(aid)).toBeNull();
    }
  });

  it("recognises the regulatory classifier purpose (v3.31.0), exactly", () => {
    expect(DcdrTenantDelegationPurpose.REGULATORY_CLASSIFIER).toBe("REGULATORY_CLASSIFIER");
    expect(isDcdrTenantDelegationAid("delegated_REGULATORY_CLASSIFIER")).toBe(true);
    expect(parseDcdrTenantDelegationPurpose("delegated_REGULATORY_CLASSIFIER")).toBe(DcdrTenantDelegationPurpose.REGULATORY_CLASSIFIER);
    expect(isDcdrWorkflowRunSessionAid("delegated_REGULATORY_CLASSIFIER")).toBe(false);
    for (const aid of ["delegated_regulatory_classifier", "delegated_REGULATORY_CLASSIFIER ", "delegated_REGULATORY", "REGULATORY_CLASSIFIER"]) {
      expect(isDcdrTenantDelegationAid(aid)).toBe(false);
      expect(parseDcdrTenantDelegationPurpose(aid)).toBeNull();
    }
  });

  it("never treats the managed-token marker or a workflow run session as a delegation, and vice versa", () => {
    expect(isDcdrTenantDelegationAid(DCDR_MANAGED_SERVICE_TOKEN_AID)).toBe(false);
    expect(isDcdrTenantDelegationAid("workflow_ONBOARDING")).toBe(false);
    expect(isDcdrTenantDelegationAid("workflow_delegated_AI_QC_JUDGE")).toBe(false);
    for (const purpose of Object.values(DcdrTenantDelegationPurpose)) {
      expect(isDcdrWorkflowRunSessionAid(`delegated_${purpose}`)).toBe(false);
    }
    expect(isDcdrWorkflowRunSessionAid("delegated_workflow_X")).toBe(false);
  });

  it("builds the check path with the id encoded, from the default or an override template", () => {
    expect(buildDcdrTenantDelegationGrantPath(DELEGATION_ID)).toBe(`/api/dcdr/tenants_delegations/${DELEGATION_ID}/grant`);
    expect(buildDcdrTenantDelegationGrantPath("a/b?c")).toBe("/api/dcdr/tenants_delegations/a%2Fb%3Fc/grant");
    expect(buildDcdrTenantDelegationGrantPath(DELEGATION_ID, "/x/:delegationId")).toBe(`/x/${DELEGATION_ID}`);
  });

  it("mints a customer-keyring token with the delegation claims", () => {
    const keyring = testKeyring();
    const nowMs = Date.now();
    const token = mintDcdrTenantDelegationToken(deps, keyring, mintOptions({ nowMs, intents: ["A", "B", "A"] }));
    const payload = DcdrSessionToken.verifyWithKeyring(deps, token, keyring);
    expect(payload).toEqual({
      id: DELEGATION_ID,
      aid: "delegated_AI_QC_JUDGE",
      cid: "tenant-acme",
      iat: nowMs,
      exp: nowMs + 300_000,
      scopes: ["execute:A", "execute:B"],
      kid: "k1",
    });
    expect(isDcdrTenantDelegationAid(payload.aid)).toBe(true);
  });

  it("takes explicit execute scopes, including execute:*", () => {
    const keyring = testKeyring();
    const token = mintDcdrTenantDelegationToken(deps, keyring, mintOptions({ intents: undefined, scopes: ["execute:*"], purpose: DcdrTenantDelegationPurpose.DATASET_RUN }));
    const payload = DcdrSessionToken.verifyWithKeyring(deps, token, keyring);
    expect(payload.scopes).toEqual(["execute:*"]);
    expect(payload.aid).toBe("delegated_DATASET_RUN");
  });

  it("mints a regulatory classifier delegation for one intent (v3.31.0)", () => {
    const keyring = testKeyring();
    const token = mintDcdrTenantDelegationToken(
      deps,
      keyring,
      mintOptions({ intents: ["AI_REGULATORY_CLASSIFIER"], purpose: DcdrTenantDelegationPurpose.REGULATORY_CLASSIFIER }),
    );
    const payload = DcdrSessionToken.verifyWithKeyring(deps, token, keyring);
    expect(payload.aid).toBe("delegated_REGULATORY_CLASSIFIER");
    expect(payload.scopes).toEqual(["execute:AI_REGULATORY_CLASSIFIER"]);
    expect(parseDcdrTenantDelegationPurpose(payload.aid)).toBe(DcdrTenantDelegationPurpose.REGULATORY_CLASSIFIER);
  });

  it.each<[string, Partial<DcdrTenantDelegationMintOptions>]>([
    ["a non-UUID delegation id", { delegationId: "run-1" }],
    ["an empty cid", { cid: "" }],
    ["a cid with spaces", { cid: " tenant-acme" }],
    ["the internal tenant", { cid: DCDR_INTERNAL_TENANT_CID }],
    ["the internal tenant in capitals", { cid: DCDR_INTERNAL_TENANT_CID.toUpperCase() }],
    ["an unknown purpose", { purpose: "OTHER" as DcdrTenantDelegationPurpose }],
    ["a zero ttl", { ttlMs: 0 }],
    ["a negative ttl", { ttlMs: -1 }],
    ["a non-finite ttl", { ttlMs: Number.POSITIVE_INFINITY }],
    ["both intents and scopes", { scopes: ["execute:*"] }],
    ["neither intents nor scopes", { intents: undefined }],
    ["no intents", { intents: [] }],
    ["a wildcard intent", { intents: ["*"] }],
    ["an intent with a space", { intents: ["A B"] }],
    ["a non-execute scope", { intents: undefined, scopes: ["*"] }],
    ["an asset scope", { intents: undefined, scopes: ["assets:write"] }],
  ])("refuses to mint with %s", (_label, overrides) => {
    expect(() => mintDcdrTenantDelegationToken(deps, testKeyring(), mintOptions(overrides))).toThrow(/^DELEGATION_MINT_INVALID: /);
  });

  it("never puts key material in an error", () => {
    const keyring = testKeyring();
    try {
      mintDcdrTenantDelegationToken(deps, keyring, mintOptions({ cid: DCDR_INTERNAL_TENANT_CID }));
      throw new Error("expected a refusal");
    } catch (e) {
      expect(String((e as Error).message)).not.toContain(keyring.keys.k1);
    }
  });

  it("carries the delegation on the report and on the log event, through JSON", () => {
    const status: TenantDelegationGrantStatusResponse = {
      delegationId: DELEGATION_ID,
      customerId: "tenant-acme",
      purpose: DcdrTenantDelegationPurpose.INTENT_TEST,
      active: true,
      intentAllowed: true,
      allowedRoutes: [DcdrTenantDelegationRoute.RUN, DcdrTenantDelegationRoute.DRY_RUN],
      expiresAt: null,
    };
    expect(JSON.parse(JSON.stringify(status))).toEqual(status);

    const delegation: ExecutionReport["delegation"] = { id: DELEGATION_ID, purpose: DcdrTenantDelegationPurpose.INTENT_TEST };
    const event: ExecutionLogEvent = { status: ExecutionStatus.OK, cid: "tenant-acme", delegation };
    expect(JSON.parse(JSON.stringify(event)).delegation).toEqual({ id: DELEGATION_ID, purpose: "INTENT_TEST" });
  });
});
