/**
 * Отозван ли access-токен сменой пароля (User.sessionsRevokedAt).
 *
 * `iat` хранится в целых секундах, поэтому токен, выданный в ту же секунду, что
 * и смена пароля, тоже считается отозванным: отличить старый от нового нельзя.
 */
export function isTokenRevoked(issuedAtSec: number | undefined, sessionsRevokedAt: Date | null): boolean {
  if (!sessionsRevokedAt) return false;
  return !issuedAtSec || issuedAtSec * 1000 <= sessionsRevokedAt.getTime();
}
