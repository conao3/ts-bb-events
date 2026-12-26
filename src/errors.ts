export function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error)
  }
  // fetch() reports every network failure as "fetch failed" and keeps the reason in the cause.
  const { cause } = error
  if (!(cause instanceof Error)) {
    return error.message
  }
  const reason = cause.message || ("code" in cause ? String(cause.code) : "")
  return reason === "" ? error.message : `${error.message}: ${reason}`
}
