/** What `err`, anything thrown, says to the person at the window. */
export function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
