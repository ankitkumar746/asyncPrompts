/**
 * Says something to screen readers from anywhere, for events no component
 * is left on the page to announce (a card closing as it resolves).
 */
export function announce(text: string): void {
  let region = document.getElementById('announcer');
  if (!region) {
    region = document.createElement('div');
    region.id = 'announcer';
    region.className = 'sr';
    region.setAttribute('aria-live', 'polite');
    document.body.append(region);
  }
  // A fresh node per announcement, so a repeat of the same words is still read.
  const line = document.createElement('p');
  line.textContent = text;
  region.append(line);
  window.setTimeout(() => line.remove(), 8000);
}
