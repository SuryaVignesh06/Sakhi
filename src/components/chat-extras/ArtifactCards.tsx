import React, { memo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, ExternalLink, FolderOpen } from 'lucide-react';
import { apiUrl, openArtifact } from '../../api';
import type { ArtifactInfo } from '../../events';
import './extras.css';

/**
 * What a turn made: images shown inline, files as cards with Open and
 * Show-in-folder. Driven by `artifact.created` events, so a file appears
 * here even when the model's reply forgets to mention it.
 */

const FORMAT_COLOR: Record<string, string> = {
  pdf: 'linear-gradient(160deg,#ff5f57,#d7261e)',
  docx: 'linear-gradient(160deg,#4b8bff,#1a5fd6)',
  xlsx: 'linear-gradient(160deg,#34c759,#1a8f3a)',
  csv: 'linear-gradient(160deg,#34c759,#1a8f3a)',
  pptx: 'linear-gradient(160deg,#ff9f0a,#e0610b)',
  md: 'linear-gradient(160deg,#8e8e93,#48484a)',
  txt: 'linear-gradient(160deg,#8e8e93,#48484a)',
  html: 'linear-gradient(160deg,#ff6b3d,#c93d12)',
  json: 'linear-gradient(160deg,#bf5af2,#8a2bc2)',
};

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

const relOf = (a: ArtifactInfo) => a.rel ?? decodeURIComponent(a.url.replace(/^\/api\/artifacts\//, ''));

export const ArtifactCards = memo(function ArtifactCards({ items }: { items: ArtifactInfo[] }) {
  const [zoom, setZoom] = useState<string | null>(null);
  if (!items.length) return null;

  return (
    <div className="art-list">
      {items.map((a) =>
        a.kind === 'image' ? (
          <figure key={a.url} className="art-image sk-glass">
            <img src={apiUrl(a.url)} alt={a.prompt ?? a.name} loading="lazy" onClick={() => setZoom(apiUrl(a.url))} />
            <div className="art-image-bar sk-glass">
              <span className="art-image-name" title={a.prompt}>{a.prompt ?? a.name}</span>
              <a className="art-btn art-btn--icon" href={`${apiUrl(a.url)}?download=1`} title="Download" aria-label="Download image">
                <Download size={14} />
              </a>
              <button type="button" className="art-btn art-btn--icon" onClick={() => void openArtifact(relOf(a), true)} title="Show in folder" aria-label="Show in folder">
                <FolderOpen size={14} />
              </button>
            </div>
          </figure>
        ) : (
          <div key={a.url} className="art-file sk-glass">
            <span className="art-icon" style={{ background: FORMAT_COLOR[a.format] ?? 'linear-gradient(160deg,#5e5ce6,#3634a3)' }} aria-hidden>
              {a.format.toUpperCase().slice(0, 4)}
            </span>
            <div className="art-meta">
              <div className="art-name" title={a.path}>{a.name}</div>
              <div className="art-sub">{a.format.toUpperCase()} · {size(a.size)}</div>
            </div>
            <div className="art-btns">
              <button type="button" className="art-btn" onClick={() => void openArtifact(relOf(a))} title="Open in its app">
                <ExternalLink size={13} /> Open
              </button>
              <button type="button" className="art-btn art-btn--icon" onClick={() => void openArtifact(relOf(a), true)} title="Show in folder" aria-label="Show in folder">
                <FolderOpen size={14} />
              </button>
              <a className="art-btn art-btn--icon" href={`${apiUrl(a.url)}?download=1`} title="Download a copy" aria-label="Download">
                <Download size={14} />
              </a>
            </div>
          </div>
        )
      )}
      {zoom && createPortal(
        <div className="art-lightbox" onClick={() => setZoom(null)} role="dialog" aria-label="Image preview">
          <img src={zoom} alt="" />
        </div>,
        document.body
      )}
    </div>
  );
});
