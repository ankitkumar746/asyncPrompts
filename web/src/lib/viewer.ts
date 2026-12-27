/** The picture shown large over the page (see PictureViewer), or null. */
let shown: Blob | null = null;
const listeners = new Set<() => void>();

export const shownPicture = () => shown;

export function showPicture(picture: Blob | null): void {
  shown = picture;
  for (const listener of listeners) listener();
}

export function onShownPicture(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
