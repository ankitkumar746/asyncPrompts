/** Pictures pasted into a text box: which of them we take, and how large they are sent. */

/** One message carries at most this many (the server's limit too). */
export const MAX_PICTURES = 6;
/** The long side of the largest picture Claude looks at; it would shrink more itself. */
const MAX_SIDE = 2576;
/** Sent as it is up to here; a larger one is packed smaller first. */
export const KEEP_BYTES = 2 * 1024 * 1024;
/** The server's limit for one picture. */
const MAX_BYTES = 5 * 1024 * 1024;
/** The kinds Claude reads. */
const KINDS = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/** Why a picture can't be sent, in words for the human. */
export class PictureError extends Error {}

const UNREADABLE = 'That picture can’t be read. Try a screenshot, or a PNG or JPEG.';
const TOO_LARGE = 'That picture is over 5 MB. Try a smaller part of the screen.';

interface Clipboard {
  files: ArrayLike<File>;
  getData: (type: string) => string;
}

/**
 * The pictures in a paste, or none when it is the browser's to handle. A
 * spreadsheet puts a picture of the cells beside their text: that is text. A
 * file copied in Finder has only its own name as text: that is a picture.
 */
export function pastedPictures(data: Clipboard): File[] {
  const pictures = Array.from(data.files).filter((f) => f.type.startsWith('image/'));
  const text = data.getData('text/plain').trim();
  return text && !pictures.some((f) => text.includes(f.name)) ? [] : pictures;
}

interface Size {
  width: number;
  height: number;
}

export function fitted(width: number, height: number): Size {
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  const side = (px: number) => Math.max(1, Math.round(px * scale));
  return { width: side(width), height: side(height) };
}

export const mayKeep = (file: Pick<Blob, 'type' | 'size'>, { width, height }: Size): boolean =>
  KINDS.includes(file.type) && file.size <= KEEP_BYTES && Math.max(width, height) <= MAX_SIDE;

function draw(image: ImageBitmap, size: Size, type: string, quality?: number): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new PictureError(UNREADABLE);
  if (type === 'image/jpeg') {
    // JPEG has no see-through dots: they would turn black.
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, size.width, size.height);
  }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, size.width, size.height);
  return new Promise((done, fail) => {
    canvas.toBlob(
      (blob) => (blob ? done(blob) : fail(new PictureError(UNREADABLE))),
      type,
      quality,
    );
  });
}

/** The picture as it is sent: untouched if it can be, else smaller. Throws a PictureError. */
export async function preparePicture(file: File): Promise<Blob> {
  const image = await createImageBitmap(file).catch(() => {
    throw new PictureError(UNREADABLE);
  });
  try {
    if (mayKeep(file, image)) return file;
    const size = fitted(image.width, image.height);
    // Screenshots stay sharp as PNG; photos only get small as JPEG.
    const png = file.type === 'image/jpeg' ? null : await draw(image, size, 'image/png');
    if (png && png.size <= KEEP_BYTES) return png;
    const jpeg = await draw(image, size, 'image/jpeg', 0.85);
    if (jpeg.size > MAX_BYTES) throw new PictureError(TOO_LARGE);
    return jpeg;
  } finally {
    image.close();
  }
}
