/** Which pnpm binary a spawn should use. Windows resolves pnpm.cmd, not pnpm. */
export function pnpmBin(platform = process.platform) {
  return platform === "win32" ? "pnpm.cmd" : "pnpm";
}

/** execFileSync options so the spawn works in cmd and PowerShell. */
export function pnpmSpawnOptions(platform = process.platform) {
  return platform === "win32" ? { shell: true } : {};
}
