import express from "express";
import { denyGameAccess, gameBan } from "../moderation/gameAccess.js";
import { installationKey } from "./sessionInstallation.js";
import { registerAvatarRoutes } from "../avatars/registerAvatarRoutes.js";
import { registerStarterGrantRoutes } from "../stats/registerStarterGrantRoutes.js";
import { registerAccountRecoveryRoutes } from "./recovery/registerAccountRecoveryRoutes.js";
import {
  AUTH_SESSION_TTL_MS,
  attachSessionInstallation,
  authenticateUser,
  claimLegacyUser,
  issueSocketTicket,
  createSession,
  createUser,
  ensureUserPrimaryInstallId,
  findLegacyReservationByInstallId,
  findUserById,
  listUsersByDeviceInstallId,
  getSessionByToken,
  initAuthService,
  invalidateSessionByToken,
  invalidateSessionsForUser,
  linkDeviceToUser,
  listUserUiSeenMarkers,
  markUserUiSeenMarkers,
  sanitizeEmail,
  sanitizeUsernameDisplay,
  updatePassword,
  validatePassword,
  verifyUserPassword,
  userAvatars,
  avatarInventory,
  avatarThumbnails,
  avatarGobblarGrants,
  accountRecovery,
} from "./authService.js";

const SESSION_COOKIE_NAME = "gobble_session";
const INSTALLATION_COOKIE_NAME = "gobble_installation";
const authContext = Symbol("request auth");
const LOGIN_DELAY_MS = 400;
const LOGIN_MAX_DELAY_MS = 4000;
const failedLogins = new Map();

function parseCookies(rawCookieHeader) {
  const out = {};
  const input = String(rawCookieHeader || "");
  if (!input) return out;
  for (const part of input.split(";")) {
    const [keyRaw, ...valueParts] = part.split("=");
    const key = String(keyRaw || "").trim();
    if (!key) continue;
    const value = valueParts.join("=").trim();
    try { out[key] = decodeURIComponent(value); } catch { out[key] = value; }
  }
  return out;
}

function isSecureRequest(req) {
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "").toLowerCase();
  const host = String(req.headers.host || "").toLowerCase();
  const isLocalhost =
    host.startsWith("localhost") ||
    host.startsWith("127.0.0.1") ||
    host.startsWith("[::1]") ||
    host.startsWith("::1");
  return !isLocalhost && (req.secure || forwardedProto === "https");
}

function getCookieDomain(req) {
  const host = String(req.headers.host || "")
    .toLowerCase()
    .split(":")[0]
    .trim();
  if (host === "gobble.fr" || host === "www.gobble.fr") {
    return "gobble.fr";
  }
  return "";
}

function serializeCookie(name, value, req, { maxAgeMs = AUTH_SESSION_TTL_MS, clear = false } = {}) {
  const parts = [`${name}=${clear ? "" : encodeURIComponent(value)}`, "Path=/", "HttpOnly", "SameSite=Lax"];
  const domain = getCookieDomain(req);
  if (domain) {
    parts.push(`Domain=${domain}`);
  }
  if (isSecureRequest(req)) parts.push("Secure");
  if (clear) {
    parts.push("Max-Age=0");
    parts.push("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
  } else {
    const maxAgeSeconds = Math.max(0, Math.floor(maxAgeMs / 1000));
    parts.push(`Max-Age=${maxAgeSeconds}`);
    parts.push(`Expires=${new Date(Date.now() + maxAgeMs).toUTCString()}`);
  }
  return parts.join("; ");
}

function sessionPayload(user) {
  return {
    id: user.id,
    usernameDisplay: user.usernameDisplay,
    email: user.email,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    lastLoginAt: user.lastLoginAt,
    isLegacyConverted: user.isLegacyConverted,
    mustResetPassword: user.mustResetPassword,
  };
}

export function rememberInstallation(req, res, key) {
  res.append("Set-Cookie", serializeCookie(INSTALLATION_COOKIE_NAME, key, req));
}

export async function getAuthContext(req) {
  if (req[authContext]) return req[authContext];
  const cookies = parseCookies(req.headers?.cookie);
  const token = cookies[SESSION_COOKIE_NAME] || "";
  const auth = token ? await getSessionByToken(token) : null;
  const key = cookies[INSTALLATION_COOKIE_NAME];
  const browserKey = /^[a-f0-9]{64}$/.test(key || "") ? key : null;
  return req[authContext] = { session: auth?.session || null, user: auth?.user || null, token, browserKey };
}

function getAttemptKey(req, username) {
  const ip = String(req.ip || req.headers["x-forwarded-for"] || "").trim().toLowerCase();
  const normalized = String(username || "").trim().toLowerCase();
  return `${ip}|${normalized}`;
}

function getLoginThrottle(req, username) {
  const key = getAttemptKey(req, username);
  const entry = failedLogins.get(key);
  if (!entry) return { key, retryAfterMs: 0 };
  const retryAfterMs = Math.max(0, Number(entry.blockedUntil) - Date.now());
  return { key, retryAfterMs };
}

function recordLoginFailure(key) {
  const previous = failedLogins.get(key) || { failures: 0, blockedUntil: 0 };
  const failures = previous.failures + 1;
  const delayMs = Math.min(LOGIN_DELAY_MS * failures, LOGIN_MAX_DELAY_MS);
  failedLogins.set(key, {
    failures,
    blockedUntil: Date.now() + delayMs,
  });
  return delayMs;
}

function clearLoginFailures(key) {
  failedLogins.delete(key);
}

async function maybeAttachDeviceToUser({
  user,
  rawInstallId,
}) {
  if (!user?.id || !rawInstallId) {
    return { ok: true, user };
  }
  await linkDeviceToUser(user.id, rawInstallId);
  await ensureUserPrimaryInstallId(user.id);
  const refreshedUser = await findUserById(user.id);
  return { ok: true, user: refreshedUser };
}

async function findLegacyReservationForInstallPair(rawInstallId, resolvedInstallId) {
  const candidates = [];
  const raw = String(rawInstallId || "").trim();
  const resolved = String(resolvedInstallId || "").trim();
  if (raw) candidates.push(raw);
  if (resolved && resolved !== raw) candidates.push(resolved);
  for (const installId of candidates) {
    const reservation = await findLegacyReservationByInstallId(installId);
    if (reservation) return reservation;
  }
  return null;
}

function buildInstallPair(installId, normalizeInstallIdRaw, resolveCanonicalInstallId) {
  const rawInstallId = normalizeInstallIdRaw(installId);
  return {
    rawInstallId,
    resolvedInstallId: rawInstallId ? resolveCanonicalInstallId(rawInstallId) || rawInstallId : "",
  };
}

function requireAuth(auth, res, req) {
  if (auth?.user) return true;
  res.setHeader("Set-Cookie", serializeCookie(SESSION_COOKIE_NAME, "", req, { clear: true }));
  res.status(401).json({ ok: false, error: "auth_required" });
  return false;
}

export function createAuthRouter({
  getActiveModerationBan,
  normalizeInstallIdRaw,
  resolveCanonicalInstallId,
  onAvatarPurchase,
  onAvatarSaved,
  isMaintenanceModeActive,
  onPasswordReset,
  connectionAudit,
}) {
  const router = express.Router();

  router.use(async (_req, _res, next) => {
    await initAuthService();
    next();
  });
  registerStarterGrantRoutes({ router, getAuthContext, requireAuth, grants: avatarGobblarGrants });
  registerAccountRecoveryRoutes(router, { recovery: accountRecovery, onPasswordReset });

  router.post("/status", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const auth = await getAuthContext(req);
    const { rawInstallId, resolvedInstallId } = buildInstallPair(
      req.body?.installId,
      normalizeInstallIdRaw,
      resolveCanonicalInstallId
    );

    if (auth.user) {
      if (auth.token) {
        res.append("Set-Cookie", serializeCookie(SESSION_COOKIE_NAME, auth.token, req));
      }
      const linked = await maybeAttachDeviceToUser({
        user: auth.user,
        rawInstallId,
        resolvedInstallId,
      });
      await attachSessionInstallation(auth, rawInstallId);
      void connectionAudit?.record(req, linked.user || auth.user, rawInstallId, 'session');
      return res.json({
        ok: true,
        status: "authenticated",
        authenticated: true,
        user: sessionPayload(linked.user || auth.user),
      });
    }

    if (rawInstallId) {
      const recognizedUsers = await listUsersByDeviceInstallId(rawInstallId, resolvedInstallId);
      if (recognizedUsers.length > 0) {
        return res.json({
          ok: true,
          status: "login_required",
          authenticated: false,
          user: recognizedUsers.length === 1 ? sessionPayload(recognizedUsers[0]) : null,
        });
      }

      const reservation = await findLegacyReservationForInstallPair(
        rawInstallId,
        resolvedInstallId
      );
      if (reservation && !reservation.claimed_user_id) {
        return res.json({
          ok: true,
          status: "legacy_profile_found",
          authenticated: false,
          legacyProfile: {
            usernameDisplay: reservation.username_display,
          },
        });
      }
    }

    return res.json({
      ok: true,
      status: "no_account",
      authenticated: false,
    });
  });

  router.post("/register", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const auth = await getAuthContext(req);
    if (auth.user) {
      res.status(409);
      return res.json({ ok: false, error: "already_authenticated" });
    }

    const usernameResult = sanitizeUsernameDisplay(req.body?.username);
    const passwordResult = validatePassword(req.body?.password);
    const emailResult = sanitizeEmail(req.body?.email);
    const { rawInstallId, resolvedInstallId } = buildInstallPair(
      req.body?.installId,
      normalizeInstallIdRaw,
      resolveCanonicalInstallId
    );

    if (!usernameResult.ok) {
      res.status(400);
      return res.json({ ok: false, error: usernameResult.error });
    }
    if (!passwordResult.ok) {
      res.status(400);
      return res.json({ ok: false, error: passwordResult.error });
    }
    if (!emailResult.ok) {
      res.status(400);
      return res.json({ ok: false, error: emailResult.error });
    }

    if (rawInstallId) {
      const reservation = await findLegacyReservationForInstallPair(rawInstallId, resolvedInstallId);
      if (reservation && !reservation.claimed_user_id) {
        res.status(409);
        return res.json({
          ok: false,
          error: "legacy_claim_required",
          legacyProfile: {
            usernameDisplay: reservation.username_display,
          },
        });
      }
    }

    const createResult = await createUser({
      usernameDisplay: usernameResult.value,
      password: String(req.body?.password || ""),
      email: emailResult.value,
      primaryInstallId: null,
      isLegacyConverted: false,
    });
    if (!createResult.ok) {
      res.status(
        createResult.error === "username_taken" ||
          createResult.error === "username_reserved" ||
          createResult.error === "device_linked_to_other_account"
          ? 409
          : 400
      );
      return res.json({
        ok: false,
        error: createResult.error,
      });
    }

    const attached = await maybeAttachDeviceToUser({
      user: createResult.user,
      rawInstallId,
      resolvedInstallId,
    });

    const session = await createSession(attached.user.id, { rawInstallId });
    res.append("Set-Cookie", serializeCookie(SESSION_COOKIE_NAME, session.token, req));
    void connectionAudit?.record(req, attached.user, rawInstallId, 'register');
    return res.json({
      ok: true,
      status: "authenticated",
      user: sessionPayload(attached.user),
    });
  });

  router.post("/claim-legacy", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const auth = await getAuthContext(req);
    if (auth.user) {
      res.status(409);
      return res.json({ ok: false, error: "already_authenticated" });
    }

    const passwordResult = validatePassword(req.body?.password);
    const emailResult = sanitizeEmail(req.body?.email);
    const { rawInstallId, resolvedInstallId } = buildInstallPair(
      req.body?.installId,
      normalizeInstallIdRaw,
      resolveCanonicalInstallId
    );
    if (!rawInstallId) {
      res.status(400);
      return res.json({ ok: false, error: "install_id_required" });
    }
    if (!passwordResult.ok) {
      res.status(400);
      return res.json({ ok: false, error: passwordResult.error });
    }
    if (!emailResult.ok) {
      res.status(400);
      return res.json({ ok: false, error: emailResult.error });
    }

    const reservation = await findLegacyReservationForInstallPair(rawInstallId, resolvedInstallId);
    if (!reservation) {
      res.status(404);
      return res.json({ ok: false, error: "legacy_profile_not_found" });
    }

    const claimResult = await claimLegacyUser({
      installId: reservation.install_id,
      password: String(req.body?.password || ""),
      email: emailResult.value,
    });
    if (!claimResult.ok) {
      res.status(
        claimResult.error === "legacy_profile_already_claimed" ? 409 : 404
      );
      return res.json({ ok: false, error: claimResult.error });
    }

    const attached = await maybeAttachDeviceToUser({
      user: claimResult.user,
      rawInstallId,
      resolvedInstallId,
    });

    const session = await createSession(attached.user.id, { rawInstallId });
    res.append("Set-Cookie", serializeCookie(SESSION_COOKIE_NAME, session.token, req));
    void connectionAudit?.record(req, attached.user, rawInstallId, 'claim');
    return res.json({
      ok: true,
      status: "authenticated",
      user: sessionPayload(attached.user),
    });
  });

  router.post("/login", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const auth = await getAuthContext(req);
    if (auth.user) {
      res.status(409);
      return res.json({ ok: false, error: "already_authenticated" });
    }

    const username = req.body?.username;
    const throttle = getLoginThrottle(req, username);
    if (throttle.retryAfterMs > 0) {
      res.status(429);
      return res.json({
        ok: false,
        error: "too_many_attempts",
        retryAfterMs: throttle.retryAfterMs,
      });
    }

    const { rawInstallId, resolvedInstallId } = buildInstallPair(
      req.body?.installId,
      normalizeInstallIdRaw,
      resolveCanonicalInstallId
    );

    const loginResult = await authenticateUser(username, String(req.body?.password || ""));
    if (!loginResult.ok) {
      const retryAfterMs = recordLoginFailure(throttle.key);
      res.status(401);
      return res.json({
        ok: false,
        error: loginResult.error,
        retryAfterMs,
      });
    }
    clearLoginFailures(throttle.key);
    const ban = gameBan(getActiveModerationBan, loginResult.user.id, installationKey(rawInstallId), auth.browserKey);
    if (ban) return denyGameAccess(res, ban);

    const attached = await maybeAttachDeviceToUser({
      user: loginResult.user,
      rawInstallId,
      resolvedInstallId,
    });

    let session;
    try {
      session = await createSession(attached.user.id, { expectedPasswordHash: loginResult.passwordHash, rawInstallId });
    } catch (error) {
      if (!["credentials_changed", "account_busy"].includes(error.message)) throw error;
      return res.status(401).json({ ok: false, error: "invalid_credentials" });
    }
    res.append("Set-Cookie", serializeCookie(SESSION_COOKIE_NAME, session.token, req));
    void connectionAudit?.record(req, attached.user, rawInstallId, 'login');
    return res.json({
      ok: true,
      status: "authenticated",
      user: sessionPayload(attached.user),
    });
  });

  router.post("/logout", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const auth = await getAuthContext(req);
    if (auth.token) {
      await invalidateSessionByToken(auth.token).catch(() => {});
    }
    res.setHeader("Set-Cookie", serializeCookie(SESSION_COOKIE_NAME, "", req, { clear: true }));
    return res.json({ ok: true });
  });

  router.post("/socket-ticket", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const auth = await getAuthContext(req);
    if (!requireAuth(auth, res, req)) return;
    const ticket = await issueSocketTicket(auth.user.id, auth.session?.deviceKey);
    return res.json({ ok: true, ticket });
  });

  router.get("/me", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const auth = await getAuthContext(req);
    if (!requireAuth(auth, res, req)) return;
    return res.json({
      ok: true,
      authenticated: true,
      user: sessionPayload(auth.user),
    });
  });

  router.get("/ui-seen", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const auth = await getAuthContext(req);
    if (!requireAuth(auth, res, req)) return;
    const markers = await listUserUiSeenMarkers(auth.user.id);
    return res.json({ ok: true, markers });
  });

  registerAvatarRoutes({ router, getAuthContext, requireAuth, repository: userAvatars, inventory: avatarInventory,
    onPurchase: onAvatarPurchase, thumbnails: avatarThumbnails, onSaved: onAvatarSaved, isMaintenanceModeActive });

  router.post("/ui-seen", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const auth = await getAuthContext(req);
    if (!requireAuth(auth, res, req)) return;
    const markers = await markUserUiSeenMarkers(auth.user.id, req.body?.markers);
    return res.json({ ok: true, markers });
  });

  router.post("/change-password", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const auth = await getAuthContext(req);
    if (!requireAuth(auth, res, req)) return;

    const newPasswordResult = validatePassword(req.body?.newPassword);
    if (!newPasswordResult.ok) {
      res.status(400);
      return res.json({ ok: false, error: newPasswordResult.error });
    }

    if (!auth.user.mustResetPassword) {
      const currentPassword = String(req.body?.currentPassword || "");
      const passwordOk = await verifyUserPassword(auth.user.id, currentPassword);
      if (!passwordOk) {
        res.status(401);
        return res.json({ ok: false, error: "invalid_current_password" });
      }
    }

    await updatePassword({
      userId: auth.user.id,
      newPassword: String(req.body?.newPassword || ""),
      clearMustResetPassword: true,
    });
    await invalidateSessionsForUser(auth.user.id, { exceptSessionId: auth.session?.id || null });
    const refreshedUser = await findUserById(auth.user.id);
    return res.json({
      ok: true,
      user: sessionPayload(refreshedUser),
    });
  });

  return router;
}
