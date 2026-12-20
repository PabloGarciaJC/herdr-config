// Ctrl+click on a web link in a terminal: opens it in the Windows browser.
// Under WSL there is no default browser for xdg-open, so the native click did nothing.
// Files and other links pass to the next handler (and then to herdr's own opener).
import { exec } from 'herdr'

export async function handleLink({ link }) {
  if (link.kind !== 'url' || !/^https?:\/\//i.test(link.url)) return 'pass'
  // explorer.exe hands the URL to the default browser; it exits 1 even when it worked.
  await exec('/mnt/c/WINDOWS/explorer.exe', [link.url], { timeout: 10_000 }).catch(() => {})
  return 'handled'
}
