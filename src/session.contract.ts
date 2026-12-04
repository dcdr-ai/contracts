/**
 * Generic session token payload for dcdr.
 * - id: session id (e.g. missionId)
 * - aid: app id (e.g. scraperId)
 */
export interface DcdrSessionPayload {
  id: string; // session id
  aid: string; // app/client id
  cid?: string; // customer id, for multi-tenant scenarios
  iat: number; // unix milliseconds
  exp: number; // unix milliseconds
  /**
   * Allowed scopes for this session token.
   *
   * Notes
   * - Scopes are treated as opaque strings by the token format; semantics are enforced by the runtime.
   * - The runtime may require execution scopes for `/api/execution/*` endpoints.
   *
   * Common scope forms
   * - `execute:*` to allow executing any intent
   * - `execute:<INTENT>` to allow a specific intent
   * - Legacy (backward compatible): include the intent name itself (e.g. `BANKING_INCIDENT_CLASSIFIER`).
   * - `*` grants full access.
   */
  scopes: string[];
  /**
   * Id of the keyring key that signed this token (v3.13.0).
   *
   * Stamped by {@link DcdrSessionToken.signWithKeyring}. A runtime verifies customer tokens and internal
   * run grants with {@link DcdrSessionToken.verifyWithKeyring}, which requires it: it selects the one key
   * to verify with, so a verifier never tries every key in turn.
   */
  kid?: string;
}

/**
 * Tenant id an internal run grant claims: the platform's own registry (v3.13.0).
 *
 * A token claiming it is only honoured when a {@link DcdrSessionKeyring} key signed it; the customer
 * session secrets can never authorize it. Which tenant a token may claim is decided by who signed it.
 */
export const DCDR_INTERNAL_TENANT_CID = "__internal__";

/** Minimum length of a keyring key, so a placeholder or a short secret is refused at load (v3.13.0). */
export const DCDR_SESSION_KEY_MIN_LENGTH = 32;

/**
 * A set of HMAC keys identified by id, one of them active (v3.13.0).
 *
 * Signing always uses `activeKeyId`. Retired keys stay in `keys` until nothing they signed can still be
 * presented, which is why this is a ring and not an active/previous pair: a pair survives one rotation.
 */
export interface DcdrSessionKeyring {
  /** Key new tokens are signed with; must be one of `keys`. */
  activeKeyId: string;
  /** Every key still accepted, by id. Values are secrets: never log or persist them in plain text. */
  keys: Record<string, string>;
}

/**
 * Answer of the control plane's run-grant check (`GET /api/dcdr/workflow-runs/:runId/grant?intent=`,
 * v3.13.0).
 *
 * The runtime refuses an internal run grant unless every flag holds: expiry is not what revokes a grant,
 * the state of its run is. From v3.24.0 the same check also vouches for a tenant run session (see
 * {@link DCDR_WORKFLOW_SESSION_AID_PREFIX}); for one that uploads or reads assets the runtime asks without
 * `intent`, and the answer's `intentAllowed` is then `false` and not consulted.
 */
export interface WorkflowRunGrantStatusResponse {
  runId: string;
  /** `true` only while the run is `RUNNING`; `QUEUED`, `WAITING` and terminal runs are `false`. */
  active: boolean;
  /** `true` only for a run with no customer. */
  internal: boolean;
  /** `true` when the run's published definition uses the intent asked about; `false` when none was asked. */
  intentAllowed: boolean;
  /** Run deadline (ISO-8601), when it has one. */
  deadlineAt: string | null;
  /**
   * The run's customer (v3.24.0); `null` for a platform run.
   *
   * A runtime refuses a tenant run session unless this equals the session's signed `cid`, so a control
   * plane that does not send it (an answer from before 3.24.0) refuses every tenant run session rather
   * than letting one act for a customer it was not minted for. Internal run grants do not read it.
   */
  customerId?: string | null;
}

/**
 * `aid` prefix of the sessions a control plane mints for one workflow run (v3.24.0): `workflow_<key>`.
 *
 * A customer-keyring session with this prefix and a UUID `id` (the run) is a **tenant run session**: the
 * runtime checks it live against its run, as it does an internal run grant, instead of looking it up in
 * the service-token allowlist, where it is never stored.
 */
export const DCDR_WORKFLOW_SESSION_AID_PREFIX = "workflow_";

/**
 * `aid` of a stored, managed service token (v3.24.0).
 *
 * Managed tokens are the ones listed in the service-token snapshot. Both sides refuse to treat this
 * marker as a workflow run session, so a managed token can never skip the allowlist.
 */
export const DCDR_MANAGED_SERVICE_TOKEN_AID = "service";

/**
 * Whether a session `aid` names a workflow run session (`workflow_<key>`, v3.24.0).
 *
 * Only the shape of the claim: it says nothing about whether the token is genuine or its run alive. The
 * caller verifies the signature first and checks the run live afterwards. The managed-token marker and a
 * bare prefix with no workflow key are never a run session.
 *
 * @param aid Signed `aid` claim of a verified session.
 * @returns `true` for `workflow_<key>` with a non-empty key.
 */
export function isDcdrWorkflowRunSessionAid(aid: string | null | undefined): boolean {
  if (typeof aid !== "string") return false;
  if (aid === DCDR_MANAGED_SERVICE_TOKEN_AID) return false;
  // Never a tenant delegation (v3.30.0): the two session kinds are checked against different answers.
  if (aid.startsWith(DCDR_TENANT_DELEGATION_AID_PREFIX)) return false;
  return aid.startsWith(DCDR_WORKFLOW_SESSION_AID_PREFIX) && aid.length > DCDR_WORKFLOW_SESSION_AID_PREFIX.length;
}

// -------------------------------------------------------------------------------------
// Tenant delegation sessions (v3.30.0)
// -------------------------------------------------------------------------------------

/**
 * `aid` prefix of a tenant delegation session (v3.30.0): `delegated_<PURPOSE>`.
 *
 * A tenant delegation is a customer-keyring session the control plane mints when **it** has to run a
 * tenant's own intents for that tenant - an AI QC judge forced onto the tenant's implementation, a dataset
 * run, an intent test (run, stream, dry run or eval), the regulatory classifier (v3.31.0). The call is the tenant's normal traffic: tenant
 * registry, entitlements, quotas, limits, billing and execution logs all apply. The runtime never looks it
 * up in the service-token allowlist; it checks it live against the delegation instead (see
 * {@link TenantDelegationGrantStatusResponse}).
 */
export const DCDR_TENANT_DELEGATION_AID_PREFIX = "delegated_";

/** Why the control plane delegates a call to a tenant's intents (v3.30.0). Wire-level: values are stable. */
export enum DcdrTenantDelegationPurpose {
  /** The AI QC judge (`AI_OUTPUT_QC_JUDGE`) scores a tenant call with the tenant's own implementation. */
  AI_QC_JUDGE = "AI_QC_JUDGE",
  /** A dataset run replays a dataset through a tenant intent. */
  DATASET_RUN = "DATASET_RUN",
  /** A tenant intent test from the control plane (run, stream, dry run or eval). */
  INTENT_TEST = "INTENT_TEST",
  /**
   * The regulatory classifier (v3.31.0) runs the tenant's copy of `AI_REGULATORY_CLASSIFIER`: one intent per
   * delegation, `RUN` only (enforced by the grant's `allowedRoutes`), same grant flow and lifetime as
   * {@link DcdrTenantDelegationPurpose.AI_QC_JUDGE}.
   */
  REGULATORY_CLASSIFIER = "REGULATORY_CLASSIFIER",
}

/** Execution route a delegation may be allowed to use (v3.30.0), all under `/api/execution/<route>/:intent`. */
export enum DcdrTenantDelegationRoute {
  /** `POST /api/execution/run/:intent`. */
  RUN = "RUN",
  /** `POST /api/execution/stream/:intent`. */
  STREAM = "STREAM",
  /** `POST /api/execution/dry-run/:intent`. */
  DRY_RUN = "DRY_RUN",
  /** `POST /api/execution/eval/:intent`. */
  EVAL = "EVAL",
}

/**
 * Error codes a runtime answers a tenant delegation with (v3.30.0), both with HTTP 403.
 *
 * A missing `execute:` scope for the intent answers the usual `SESSION_SCOPE_FORBIDDEN`.
 */
export enum DcdrTenantDelegationErrorCode {
  /**
   * The route is not one a delegation may use - anything but `run`, `stream`, `dry-run` or `eval` with an
   * intent under `/api/execution` - or (with `reason: ROUTE_NOT_ALLOWED`) not among the delegation's
   * `allowedRoutes`.
   */
  DELEGATION_ROUTE_FORBIDDEN = "DELEGATION_ROUTE_FORBIDDEN",
  /** The live check refused the delegation; the body carries `reason` ({@link DcdrTenantDelegationRefusalReason}). */
  DELEGATION_REFUSED = "DELEGATION_REFUSED",
}

/** Why a runtime refused a tenant delegation (v3.30.0): the `reason` of a 403 body. */
export enum DcdrTenantDelegationRefusalReason {
  /** The runtime has no control-plane check wired (demo or `--registry` mode): every delegation is refused. */
  CHECK_UNAVAILABLE = "CHECK_UNAVAILABLE",
  /** The check failed, timed out, answered 5xx or an incomplete body. Not cached: the next call asks again. */
  CHECK_FAILED = "CHECK_FAILED",
  /** The control plane answered 404 (no such delegation) or 400 (malformed question). */
  NOT_FOUND = "NOT_FOUND",
  /** `active` is not `true`: the delegation ended, was revoked or expired. */
  NOT_ACTIVE = "NOT_ACTIVE",
  /** `customerId` is not the session's signed `cid`. */
  CUSTOMER_MISMATCH = "CUSTOMER_MISMATCH",
  /** `purpose` is not the purpose the session's `aid` names. */
  PURPOSE_MISMATCH = "PURPOSE_MISMATCH",
  /** `delegationId` is not the session's `id`. */
  DELEGATION_MISMATCH = "DELEGATION_MISMATCH",
  /** `intentAllowed` is not `true` for the intent of the call. */
  INTENT_NOT_ALLOWED = "INTENT_NOT_ALLOWED",
  /** The route of the call is not in `allowedRoutes` (answered with `DELEGATION_ROUTE_FORBIDDEN`). */
  ROUTE_NOT_ALLOWED = "ROUTE_NOT_ALLOWED",
}

/**
 * Default control-plane path of the delegation check (v3.30.0); `:delegationId` is replaced by the
 * URL-encoded delegation id and the intent goes in the `intent` query parameter. The runtime reads an
 * override from `DCDR_TENANT_DELEGATION_GRANT_PATH`.
 */
export const DCDR_TENANT_DELEGATION_GRANT_PATH_TEMPLATE = "/api/dcdr/tenants_delegations/:delegationId/grant";

/**
 * Answer of the control plane's delegation check (v3.30.0):
 * `GET /api/dcdr/tenants_delegations/:delegationId/grant?intent=<INTENT>` (200; 404 and 400 refuse).
 *
 * The runtime allows a delegated call only when **every** condition holds: `active`, `customerId` equals
 * the session's signed `cid`, `purpose` equals the purpose of the session's `aid`, `delegationId` equals the
 * session's `id`, `intentAllowed`, and the call's route is in `allowedRoutes`. The answer is cached for 30 s
 * per delegation, tenant, purpose, intent and route, so revoking a delegation stops it within that window.
 */
export interface TenantDelegationGrantStatusResponse {
  delegationId: string;
  /** The tenant the delegation acts for. */
  customerId: string;
  purpose: DcdrTenantDelegationPurpose;
  /** `true` while the delegation stands (not ended, revoked or expired). */
  active: boolean;
  /** `true` when the delegation covers the intent asked about. */
  intentAllowed: boolean;
  /** Routes the delegation may use; a call on any other route is refused. */
  allowedRoutes: DcdrTenantDelegationRoute[];
  /** End of the delegation (ISO-8601), when it has one. */
  expiresAt: string | null;
}

/**
 * Path of the delegation check for one delegation (v3.30.0), from {@link DCDR_TENANT_DELEGATION_GRANT_PATH_TEMPLATE}
 * or an override template holding `:delegationId`.
 *
 * @param delegationId Delegation id (the session's `id`); URL-encoded into the path.
 * @param template Path template; defaults to {@link DCDR_TENANT_DELEGATION_GRANT_PATH_TEMPLATE}.
 * @returns The path, without the `intent` query parameter.
 */
export function buildDcdrTenantDelegationGrantPath(
  delegationId: string,
  template: string = DCDR_TENANT_DELEGATION_GRANT_PATH_TEMPLATE,
): string {
  return template.replace(":delegationId", encodeURIComponent(String(delegationId ?? "")));
}

/**
 * The delegation purpose a session `aid` names (`delegated_<PURPOSE>`, v3.30.0).
 *
 * Exact match only: the prefix followed by one {@link DcdrTenantDelegationPurpose} value, case-sensitive,
 * nothing before or after. The managed-token marker, workflow run sessions and unknown purposes are `null`.
 *
 * @param aid Signed `aid` claim of a verified session.
 * @returns The purpose, or `null` when the aid is not a tenant delegation.
 */
export function parseDcdrTenantDelegationPurpose(aid: string | null | undefined): DcdrTenantDelegationPurpose | null {
  if (typeof aid !== "string") return null;
  if (aid === DCDR_MANAGED_SERVICE_TOKEN_AID) return null;
  if (!aid.startsWith(DCDR_TENANT_DELEGATION_AID_PREFIX)) return null;
  const purpose = aid.slice(DCDR_TENANT_DELEGATION_AID_PREFIX.length);
  const known = Object.values(DcdrTenantDelegationPurpose) as string[];
  return known.includes(purpose) ? (purpose as DcdrTenantDelegationPurpose) : null;
}

/**
 * Whether a session `aid` names a tenant delegation (`delegated_<PURPOSE>` with a known purpose, v3.30.0).
 *
 * Only the shape of the claim, like {@link isDcdrWorkflowRunSessionAid}, and never `true` for an aid that
 * one accepts: the caller verifies the signature first and checks the delegation live afterwards.
 *
 * @param aid Signed `aid` claim of a verified session.
 * @returns `true` for the prefix plus a known purpose.
 */
export function isDcdrTenantDelegationAid(aid: string | null | undefined): boolean {
  return parseDcdrTenantDelegationPurpose(aid) !== null;
}

/** A delegation id: an RFC 4122-shaped UUID (8-4-4-4-12 hex), whatever its version. */
const DCDR_TENANT_DELEGATION_ID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A tenant id a runtime accepts as a customer `cid` (a UUID matches it too). */
const DCDR_TENANT_DELEGATION_CID_REGEX = /^[A-Za-z0-9._-]{3,128}$/;

/** What {@link mintDcdrTenantDelegationToken} signs (v3.30.0). Give `intents` or `scopes`, not both. */
export interface DcdrTenantDelegationMintOptions {
  /** Delegation id (UUID): the session's `id`, and what the runtime asks the control plane about. */
  delegationId: string;
  /** Tenant the delegation acts for; never the internal tenant. */
  cid: string;
  purpose: DcdrTenantDelegationPurpose;
  /** Intents the token may execute; each becomes `execute:<INTENT>`. */
  intents?: string[];
  /** Scopes as signed, each `execute:<INTENT>` or `execute:*`. */
  scopes?: string[];
  /** Lifetime in milliseconds; must be greater than 0. */
  ttlMs: number;
  /** Issue time in unix milliseconds (default `Date.now()`). */
  nowMs?: number;
}

/**
 * Mints a tenant delegation token with a customer keyring (v3.30.0).
 *
 * Wraps {@link DcdrSessionToken.signWithKeyring} with the claims a runtime expects: `id` = delegation id,
 * `aid` = `delegated_<PURPOSE>`, `cid` = the tenant, `scopes` = `execute:<INTENT>` per intent (or
 * `execute:*`). The control plane presents it as `Authorization: Bearer <token>` with no `x-api-key` and no
 * `x-session-bypass`, and stores nothing about it in the service-token snapshot.
 *
 * @param deps HMAC implementation (Node `crypto`), as for {@link DcdrSessionToken.sign}.
 * @param keyring The **customer** keyring (`SESSION_KEYRING` on the runtime), never the internal one.
 * @param options Claims; see {@link DcdrTenantDelegationMintOptions}.
 * @returns The token. Never log it.
 * @throws Error `DELEGATION_MINT_INVALID: ...` when an option is unusable (the message names the option,
 *   never key material), or any error of {@link DcdrSessionToken.signWithKeyring}.
 */
export function mintDcdrTenantDelegationToken(
  deps: HmacDeps,
  keyring: DcdrSessionKeyring,
  options: DcdrTenantDelegationMintOptions,
): string {
  const fail = (what: string): never => {
    throw new Error(`DELEGATION_MINT_INVALID: ${what}`);
  };
  if (!options || typeof options !== "object") fail("options are required");

  const delegationId = typeof options.delegationId === "string" ? options.delegationId : "";
  if (!DCDR_TENANT_DELEGATION_ID_REGEX.test(delegationId)) fail("delegationId must be a UUID");

  const cid = typeof options.cid === "string" ? options.cid : "";
  if (!DCDR_TENANT_DELEGATION_CID_REGEX.test(cid)) fail("cid must match [A-Za-z0-9._-]{3,128}");
  if (cid.toLowerCase() === DCDR_INTERNAL_TENANT_CID) fail("cid cannot be the internal tenant");

  if (!(Object.values(DcdrTenantDelegationPurpose) as string[]).includes(options.purpose)) fail("purpose is not a known purpose");

  const ttlMs = options.ttlMs;
  if (typeof ttlMs !== "number" || !Number.isFinite(ttlMs) || ttlMs <= 0) fail("ttlMs must be a number greater than 0");

  const hasIntents = options.intents !== undefined;
  const hasScopes = options.scopes !== undefined;
  if (hasIntents === hasScopes) fail("give exactly one of intents or scopes");

  let scopes: string[] = [];
  if (hasIntents) {
    if (!Array.isArray(options.intents) || options.intents.length === 0) fail("intents must be a non-empty array");
    scopes = (options.intents as string[]).map((intent) => {
      if (typeof intent !== "string" || !/^[^\s*]+$/.test(intent)) fail("each intent must be a non-empty name without spaces or '*'");
      return `execute:${intent}`;
    });
  } else {
    if (!Array.isArray(options.scopes) || options.scopes.length === 0) fail("scopes must be a non-empty array");
    scopes = (options.scopes as string[]).map((scope) => {
      if (typeof scope !== "string" || !/^execute:[^\s]+$/.test(scope)) fail("each scope must be execute:<INTENT> or execute:*");
      return scope;
    });
  }

  const nowMs = options.nowMs ?? Date.now();
  if (typeof nowMs !== "number" || !Number.isFinite(nowMs)) fail("nowMs must be a finite number");

  return DcdrSessionToken.signWithKeyring(
    deps,
    {
      id: delegationId,
      aid: `${DCDR_TENANT_DELEGATION_AID_PREFIX}${options.purpose}`,
      cid,
      iat: nowMs,
      exp: nowMs + ttlMs,
      scopes: Array.from(new Set(scopes)),
    },
    keyring,
  );
}

/** Raw JSON shape of a keyring before validation. */
interface DcdrSessionKeyringJson {
  activeKeyId?: unknown;
  keys?: unknown;
}

/**
 * Parses and validates a keyring from its JSON form (a system setting or an environment variable).
 *
 * Fails loudly on anything a verifier could not use safely: a missing or unknown active key, a key id
 * outside `[A-Za-z0-9._-]{1,64}`, or a key shorter than {@link DCDR_SESSION_KEY_MIN_LENGTH}. Messages
 * name ids, never key material.
 *
 * @param raw JSON text.
 * @returns The keyring.
 * @throws Error `KEYRING_INVALID: ...` when the text is not a usable keyring.
 */
export function parseDcdrSessionKeyring(raw: string): DcdrSessionKeyring {
  let parsed: DcdrSessionKeyringJson;
  try {
    parsed = JSON.parse(String(raw ?? "")) as DcdrSessionKeyringJson;
  } catch {
    throw new Error("KEYRING_INVALID: not JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("KEYRING_INVALID: not an object");
  }
  const keysRaw = parsed.keys;
  if (!keysRaw || typeof keysRaw !== "object" || Array.isArray(keysRaw)) {
    throw new Error("KEYRING_INVALID: keys must be an object of id -> key");
  }
  const keys: Record<string, string> = {};
  for (const [id, value] of Object.entries(keysRaw as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(id)) {
      throw new Error(`KEYRING_INVALID: key id '${id.slice(0, 64)}' must match [A-Za-z0-9._-]{1,64}`);
    }
    if (typeof value !== "string" || value.length < DCDR_SESSION_KEY_MIN_LENGTH) {
      throw new Error(`KEYRING_INVALID: key '${id}' must be a string of at least ${DCDR_SESSION_KEY_MIN_LENGTH} characters`);
    }
    keys[id] = value;
  }
  if (Object.keys(keys).length === 0) {
    throw new Error("KEYRING_INVALID: no keys");
  }
  const activeKeyId = typeof parsed.activeKeyId === "string" ? parsed.activeKeyId : "";
  if (!activeKeyId || !Object.prototype.hasOwnProperty.call(keys, activeKeyId)) {
    throw new Error("KEYRING_INVALID: activeKeyId must name one of keys");
  }
  return { activeKeyId, keys };
}

/**
 * Crypto dependencies injected from Node runtimes (backend/dcdr).
 * This avoids importing "crypto" in shared libs that may be bundled for web.
 */
export interface HmacDeps {
  createHmac: (
    alg: "sha256",
    key: string,
  ) => {
    update: (data: string) => any;
    digest: (encoding: "base64") => string;
  };
  timingSafeEqual?: (a: Uint8Array, b: Uint8Array) => boolean;
}

/**
 * Token format:
 *   token = base64url(JSON(payload)) + "." + base64url(HMAC_SHA256(secret, payloadB64url))
 */
export class DcdrSessionToken {
  static sign(
    deps: HmacDeps,
    payload: DcdrSessionPayload,
    secret: string,
  ): string {
    this.assertValidPayload(payload);

    const payloadJson = JSON.stringify(payload);
    const payloadB64url = base64urlEncode(utf8ToBytes(payloadJson));

    const sigB64 = deps
      .createHmac("sha256", secret)
      .update(payloadB64url)
      .digest("base64");
    const sigB64url = base64ToBase64url(sigB64);

    return `${payloadB64url}.${sigB64url}`;
  }

  static verify(
    deps: HmacDeps,
    token: string,
    secrets: string[] | string,
    opts?: { clockSkewSeconds?: number; revokeBeforeIat?: number },
  ): DcdrSessionPayload {
    const secretsArr = Array.isArray(secrets) ? secrets : [secrets];
    const clockSkewMilliseconds = (opts?.clockSkewSeconds ?? 30) * 1000;

    if (!token || typeof token !== "string") throw new Error("TOKEN_MISSING");

    const parts = token.split(".");
    if (parts.length !== 2) throw new Error("TOKEN_FORMAT_INVALID");

    const [payloadB64url, sigB64url] = parts;
    if (!payloadB64url || !sigB64url) throw new Error("TOKEN_FORMAT_INVALID");

    const sigB64 = base64urlToBase64(sigB64url);

    // Verify signature against any allowed secret (rotation)
    let ok = false;
    for (const secret of secretsArr) {
      const expectedB64 = deps
        .createHmac("sha256", secret)
        .update(payloadB64url)
        .digest("base64");
      if (safeEqualBase64(deps, expectedB64, sigB64)) {
        ok = true;
        break;
      }
    }
    if (!ok) throw new Error("TOKEN_SIGNATURE_INVALID");

    // Decode payload
    const payloadJson = bytesToUtf8(base64urlDecodeToBytes(payloadB64url));
    const payload = normalizePayloadTimes(
      JSON.parse(payloadJson) as DcdrSessionPayload,
    );

    this.assertValidPayload(payload);

    // Time checks (unix milliseconds)
    const now = Date.now();

    if (opts?.revokeBeforeIat && payload.iat < opts.revokeBeforeIat) {
      throw new Error("TOKEN_REVOKED");
    }

    if (payload.iat > now + clockSkewMilliseconds) {
      throw new Error("TOKEN_IAT_IN_FUTURE");
    }

    if (payload.exp < now - clockSkewMilliseconds) {
      throw new Error("TOKEN_EXPIRED");
    }

    return payload;
  }

  /**
   * Signs a payload with the keyring's active key and stamps its id as `kid` (v3.13.0).
   *
   * @param deps HMAC implementation.
   * @param payload Claims; any `kid` given is replaced by the active key id.
   * @param keyring Keyring (see {@link parseDcdrSessionKeyring}).
   * @returns The token.
   * @throws Error `KEYRING_ACTIVE_KEY_MISSING` when the active key is not in the ring.
   */
  static signWithKeyring(
    deps: HmacDeps,
    payload: DcdrSessionPayload,
    keyring: DcdrSessionKeyring,
  ): string {
    const key = keyringKey(keyring, keyring?.activeKeyId);
    if (key === undefined) throw new Error("KEYRING_ACTIVE_KEY_MISSING");
    return this.sign(deps, { ...payload, kid: keyring.activeKeyId }, key);
  }

  /**
   * Verifies a keyring-signed token with exactly the key its `kid` names (v3.13.0).
   *
   * The `kid` is read from the still-unverified payload only to select the key; nothing else in the
   * payload is trusted before the signature checks, and no other key is tried. A token without a `kid`,
   * or naming a key the ring does not hold, is refused - a retired key keeps verifying for as long as it
   * stays in the ring.
   *
   * @param deps HMAC implementation.
   * @param token Token.
   * @param keyring Keyring holding every key still accepted.
   * @param opts Clock skew and global revocation, as {@link DcdrSessionToken.verify}.
   * @returns The verified payload.
   * @throws Error `TOKEN_KID_MISSING`, `TOKEN_KID_UNKNOWN`, or any error of {@link DcdrSessionToken.verify}.
   */
  static verifyWithKeyring(
    deps: HmacDeps,
    token: string,
    keyring: DcdrSessionKeyring,
    opts?: { clockSkewSeconds?: number; revokeBeforeIat?: number },
  ): DcdrSessionPayload {
    let kid: string | undefined;
    try {
      kid = this.decodeUnverified(token).kid;
    } catch {
      throw new Error("TOKEN_FORMAT_INVALID");
    }
    if (typeof kid !== "string" || !kid) throw new Error("TOKEN_KID_MISSING");
    const key = keyringKey(keyring, kid);
    if (key === undefined) throw new Error("TOKEN_KID_UNKNOWN");
    const payload = this.verify(deps, token, key, opts);
    if (payload.kid !== kid) throw new Error("TOKEN_KID_UNKNOWN");
    return payload;
  }

  static decodeUnverified(token: string): DcdrSessionPayload {
    const [payloadB64url] = (token ?? "").split(".");
    if (!payloadB64url) throw new Error("TOKEN_FORMAT_INVALID");

    const payloadJson = bytesToUtf8(base64urlDecodeToBytes(payloadB64url));
    const payload = normalizePayloadTimes(
      JSON.parse(payloadJson) as DcdrSessionPayload,
    );

    this.assertValidPayload(payload);
    return payload;
  }

  private static assertValidPayload(p: DcdrSessionPayload): void {
    if (!p || typeof p !== "object") throw new Error("PAYLOAD_INVALID");

    if (!p.id || typeof p.id !== "string")
      throw new Error("PAYLOAD_ID_INVALID");
    if (!p.aid || typeof p.aid !== "string")
      throw new Error("PAYLOAD_AID_INVALID");

    if (typeof p.iat !== "number" || !Number.isFinite(p.iat))
      throw new Error("PAYLOAD_IAT_INVALID");
    if (typeof p.exp !== "number" || !Number.isFinite(p.exp))
      throw new Error("PAYLOAD_EXP_INVALID");

    if (
      !Array.isArray(p.scopes) ||
      p.scopes.some((s) => typeof s !== "string" || !s)
    ) {
      throw new Error("PAYLOAD_SCOPES_INVALID");
    }

    if (p.kid !== undefined && (typeof p.kid !== "string" || !p.kid)) {
      throw new Error("PAYLOAD_KID_INVALID");
    }
  }
}

/**
 * Looks a key up by id as an own property only, so an id such as `__proto__` or `toString` can never
 * resolve to something that is not a key of the ring.
 *
 * @param keyring Keyring.
 * @param id Key id.
 * @returns The key, or `undefined`.
 */
function keyringKey(keyring: DcdrSessionKeyring | undefined, id: string | undefined): string | undefined {
  if (!keyring || !keyring.keys || typeof id !== "string") return undefined;
  if (!Object.prototype.hasOwnProperty.call(keyring.keys, id)) return undefined;
  const key = keyring.keys[id];
  return typeof key === "string" && key.length > 0 ? key : undefined;
}

function normalizePayloadTimes(p: DcdrSessionPayload): DcdrSessionPayload {
  // Accept legacy unix seconds timestamps: heuristic based on magnitude.
  // - unix seconds in 2026 ~ 1.7e9
  // - unix milliseconds in 2026 ~ 1.7e12
  const normalize = (n: number): number => {
    if (!Number.isFinite(n)) return n;
    if (n < 100_000_000_000) return Math.floor(n * 1000); // likely seconds
    return Math.floor(n); // milliseconds
  };

  if (p && typeof p === "object") {
    (p as any).iat = normalize((p as any).iat);
    (p as any).exp = normalize((p as any).exp);
  }
  return p;
}

// -------------------------------------------------------------------------------------
// Internal helpers (no direct "crypto" import)
// -------------------------------------------------------------------------------------

function safeEqualBase64(deps: HmacDeps, aB64: string, bB64: string): boolean {
  if (aB64.length !== bB64.length) return false;

  if (deps.timingSafeEqual) {
    const a = base64DecodeToBytes(aB64);
    const b = base64DecodeToBytes(bB64);
    if (a.length !== b.length) return false;
    return deps.timingSafeEqual(a, b);
  }

  // Fallback: normal compare (OK for internal usage)
  return aB64 === bB64;
}

function base64ToBase64url(b64: string): string {
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64urlToBase64(b64url: string): string {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/");
  const pad = (4 - (b64.length % 4)) % 4;
  return b64 + "=".repeat(pad);
}

function base64urlEncode(bytes: Uint8Array): string {
  return base64ToBase64url(base64Encode(bytes));
}

function base64urlDecodeToBytes(b64url: string): Uint8Array {
  return base64DecodeToBytes(base64urlToBase64(b64url));
}

function base64Encode(bytes: Uint8Array): string {
  // Node runtime (dynamic access avoids bundler static detection)
  const g: any = globalThis as any;
  if (g.Buffer && typeof g.Buffer.from === "function") {
    return g.Buffer.from(bytes).toString("base64");
  }

  // Browser fallback
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  // eslint-disable-next-line no-undef
  return btoa(bin);
}

function base64DecodeToBytes(b64: string): Uint8Array {
  // Node runtime (dynamic access avoids bundler static detection)
  const g: any = globalThis as any;
  if (g.Buffer && typeof g.Buffer.from === "function") {
    return new Uint8Array(g.Buffer.from(b64, "base64"));
  }

  // Browser fallback
  // eslint-disable-next-line no-undef
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function utf8ToBytes(s: string): Uint8Array {
  // Prefer standard API first (works in modern Node and browsers)
  // eslint-disable-next-line no-undef
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(s);

  // Node fallback without referencing Buffer symbol directly
  const g: any = globalThis as any;
  if (g.Buffer && typeof g.Buffer.from === "function") {
    return new Uint8Array(g.Buffer.from(s, "utf8"));
  }

  throw new Error("UTF8_ENCODER_UNAVAILABLE");
}

function bytesToUtf8(bytes: Uint8Array): string {
  // Prefer standard API first (works in modern Node and browsers)
  // eslint-disable-next-line no-undef
  if (typeof TextDecoder !== "undefined")
    return new TextDecoder("utf-8").decode(bytes);

  // Node fallback without referencing Buffer symbol directly
  const g: any = globalThis as any;
  if (g.Buffer && typeof g.Buffer.from === "function") {
    return g.Buffer.from(bytes).toString("utf8");
  }

  throw new Error("UTF8_DECODER_UNAVAILABLE");
}
