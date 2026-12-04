export const EDIT_IDLE_MS = 30 * 60 * 1000;

export type EditSession = { releaseId: number; expiresAt: number };

export function startEditSession(releaseId: number, now = Date.now()): EditSession {
  return { releaseId, expiresAt: now + EDIT_IDLE_MS };
}

export function isEditSessionActive(session: EditSession | null, releaseId: number | undefined, now = Date.now()) {
  return session !== null && session.releaseId === releaseId && now < session.expiresAt;
}
