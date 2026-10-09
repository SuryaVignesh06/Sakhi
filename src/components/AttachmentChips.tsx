import { FileCode, FileText, Folder, Image as ImageIcon, Link2, X } from 'lucide-react';
import type { Attachment } from '../PlusMenu';
import './AttachmentChips.css';

/** What is attached to the next message, above the composer's text box. */
export default function AttachmentChips({
  items,
  onRemove,
}: {
  items: Attachment[];
  onRemove: (id: string) => void;
}) {
  if (!items.length) return null;
  return (
    <div className="att-row" onClick={(e) => e.stopPropagation()}>
      {items.map((a) => {
        const Icon = a.kind === 'folder' ? Folder : a.kind === 'image' ? ImageIcon : a.kind === 'code' ? FileCode : a.kind === 'url' ? Link2 : FileText;
        return (
          <span key={a.id} className="att-chip" title={a.path ?? a.name}>
            {a.preview ? <img src={a.preview} alt="" className="att-thumb" /> : <Icon size={14} className="att-icon" />}
            <span className="att-name">{a.name}</span>
            {a.kind === 'folder' && a.count !== undefined && <span className="att-meta">{a.count} files</span>}
            <button type="button" className="att-x" onClick={() => onRemove(a.id)} aria-label={`Remove ${a.name}`}>
              <X size={12} />
            </button>
          </span>
        );
      })}
    </div>
  );
}
