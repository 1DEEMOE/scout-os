/** Server-side: whether this server can connect Gmail during setup (same check the welcome page uses). */
export function emailStepAvailable(): boolean {
  return !!process.env.GOOGLE_CLIENT_ID;
}
