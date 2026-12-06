export type StartupAuthFailureAction = "continue" | "login";

export function resolveStartupAuthFailure(
  status: number | undefined,
  hasCachedAuth: boolean,
): StartupAuthFailureAction {
  if (status === 401 || status === 403) return "login";
  if (hasCachedAuth) return "continue";
  return "login";
}
