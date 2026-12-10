/** Whether a file's film floats in picture in picture, and when that last changed. */
export interface FloatState {
  on: boolean
  at: number
}

/**
 * Whether a tab that just closed was floating its film. Closing the tab ends the page, and the
 * page's «off» can arrive just before the tab is gone, so a very recent «off» counts as floating.
 */
export function floatedWhenClosed(state: FloatState | undefined, now: number, graceMs = 1500): boolean {
  return Boolean(state && (state.on || now - state.at < graceMs))
}
