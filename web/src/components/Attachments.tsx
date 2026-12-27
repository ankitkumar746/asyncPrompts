import { useState } from 'react';
import type { AttachmentRef } from '../api/types';
import { useAttachment } from '../hooks/useAttachment';

/** Images Claude attached to a card or a reply. Click one to see it full size. */
export function Attachments({ files }: { files: readonly AttachmentRef[] | undefined }) {
  if (!files?.length) return null;
  return (
    <div className="attachments" data-count={files.length > 1 ? 'many' : 'one'}>
      {files.map((file) => (
        <Attachment key={file.id} file={file} />
      ))}
    </div>
  );
}

function Attachment({ file }: { file: AttachmentRef }) {
  const { url, problem } = useAttachment(file.id);
  const [zoomed, setZoomed] = useState(false);

  if (problem) return <p className="attachment attachment--failed">Couldn’t load {file.name}</p>;
  return (
    <figure className="attachment" data-zoomed={zoomed || undefined}>
      <button
        type="button"
        className="attachment__frame"
        aria-expanded={zoomed}
        aria-label={`${file.name}: ${zoomed ? 'show smaller' : 'show full size'}`}
        onClick={() => setZoomed(!zoomed)}
        disabled={!url}
      >
        {url ? <img src={url} alt={file.name} /> : <span className="attachment__loading" />}
      </button>
      <figcaption>{file.name}</figcaption>
    </figure>
  );
}
