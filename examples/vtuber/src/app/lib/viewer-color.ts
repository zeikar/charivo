/** Picks a colour by name, so a viewer keeps theirs across messages and shows. */
export function viewerColor(viewer: string, colors: readonly string[]): string {
  let hash = 0;
  for (const char of viewer) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return colors[Math.abs(hash) % colors.length];
}
