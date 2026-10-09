import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, Check, ChevronRight, Clipboard, Copy, Download, FileText, Folder,
  Globe, Link2, MoreHorizontal, Plus, Settings, X, ImagePlus, Sparkles, PenTool, Grid3x3,
} from 'lucide-react';
import './PlusMenu.css';

/**
 * The "+" menu. Six entries, deliberately.
 *
 * Anything context-aware (screen capture, quick note, ask-about-screen) belongs
 * to the Floating Assistant Panel, not here — duplicating them across both
 * surfaces is what makes these menus rot. This one only adds input to the
 * current conversation.
 */

export interface Attachment {
  id: string;
  kind: 'file' | 'folder' | 'image' | 'text' | 'url' | 'code';
  name: string;
  size?: number;
  /** Object URL for previews; revoked when the attachment is removed. */
  preview?: string;
  file?: File;
  text?: string;
  /** Where it lives on disk (desktop app only), so the agent can open it. */
  path?: string;
  /** A folder attachment: how many files were inside. */
  count?: number;
}

/** The real path of a picked file, when the desktop bridge can tell. */
function pathOf(f: File): string {
  try {
    return (window as unknown as { sakhi?: { pathForFile?: (f: File) => string } }).sakhi?.pathForFile?.(f) ?? '';
  } catch {
    return '';
  }
}

type Panel = 'root' | 'more' | 'image';

/** What the next message makes, when the image switch is on. */
export type ImageMode = 'auto' | 'draw' | 'pixel';
const IMAGE_MODES: { id: ImageMode; label: string; hint: string; Icon: typeof Sparkles }[] = [
  { id: 'auto', label: 'Best image model', hint: 'OpenAI / Gemini / FLUX, whichever is set up', Icon: Sparkles },
  { id: 'draw', label: 'Drawn by the chat model', hint: 'Any model — it plans the picture, then paints it as vector art', Icon: PenTool },
  { id: 'pixel', label: 'Pixel art', hint: 'Any model — it decides the colour of every pixel', Icon: Grid3x3 },
];
const IMAGE_LABEL: Record<ImageMode, string> = { auto: 'Image', draw: 'Drawn image', pixel: 'Pixel art' };

export default function PlusMenu({
  onAttach,
  webSearch,
  onToggleWebSearch,
  onOpenSettings,
  onOpenIntegrations,
  getTranscript,
  imageMode = null,
  onImageMode,
}: {
  onAttach: (a: Attachment[]) => void;
  webSearch: boolean;
  onToggleWebSearch: (on: boolean) => void;
  onOpenSettings?: () => void;
  /** Opens the Integrations page, where apps are really connected. */
  onOpenIntegrations?: () => void;
  /** The conversation as Markdown, for export and copy. */
  getTranscript?: () => string;
  /** The image switch: null = off; otherwise the next message is a picture to make. */
  imageMode?: ImageMode | null;
  onImageMode?: (mode: ImageMode | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [panel, setPanel] = useState<Panel>('root');
  const [note, setNote] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    setPanel('root');
    setNote(null);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);

  const kindOf = (f: File): Attachment['kind'] => {
    if (f.type.startsWith('image/')) return 'image';
    if (/\.(ts|tsx|js|jsx|py|rs|go|java|c|cpp|css|html|json|sh)$/i.test(f.name)) return 'code';
    return 'file';
  };

  const takeFiles = (list: FileList | null, asFolder = false) => {
    if (!list?.length) return;
    const files = [...list];

    /* A folder is ONE attachment — the folder — not a chip per file inside
       it. Its path is the first file's path with the part below the folder
       cut off. */
    if (asFolder) {
      const first = files[0] as File & { webkitRelativePath?: string };
      const rel = first.webkitRelativePath || first.name;
      const folderName = rel.split('/')[0] || 'Folder';
      const full = pathOf(first);
      const below = rel.split('/').slice(1).join('/');
      const folderPath = full && below && full.replace(/\\/g, '/').endsWith(`/${below}`)
        ? full.slice(0, full.length - below.length - 1)
        : '';
      onAttach([{
        id: crypto.randomUUID(),
        kind: 'folder',
        name: folderName,
        path: folderPath || undefined,
        count: files.length,
        size: files.reduce((n, f) => n + f.size, 0),
      }]);
      close();
      return;
    }

    const items: Attachment[] = files.map((f) => ({
      id: crypto.randomUUID(),
      kind: kindOf(f),
      name: f.name,
      size: f.size,
      file: f,
      path: pathOf(f) || undefined,
      preview: f.type.startsWith('image/') ? URL.createObjectURL(f) : undefined,
    }));
    onAttach(items);
    close();
  };

  const download = (name: string, text: string) => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  const exportChat = () => {
    const md = getTranscript?.() ?? '';
    if (!md.trim()) { setNote('Nothing to export yet.'); return; }
    download(`sakhi-chat-${new Date().toISOString().slice(0, 10)}.md`, md);
    close();
  };

  const copyChat = async () => {
    const md = getTranscript?.() ?? '';
    if (!md.trim()) { setNote('Nothing to copy yet.'); return; }
    try {
      await navigator.clipboard.writeText(md);
      setNote('Conversation copied.');
      setTimeout(close, 900);
    } catch (e) {
      setNote(`Could not copy — ${(e as Error).message}`);
    }
  };

  /**
   * Reads the clipboard and decides what it is — the user never picks a type.
   * Falls back to plain text when the async Clipboard API is unavailable or
   * permission is refused, which is common outside a secure context.
   */
  const pasteClipboard = async () => {
    setNote('Reading clipboard…');
    try {
      if (navigator.clipboard?.read) {
        const items = await navigator.clipboard.read();
        const out: Attachment[] = [];

        for (const item of items) {
          const imageType = item.types.find((t) => t.startsWith('image/'));
          if (imageType) {
            const blob = await item.getType(imageType);
            const file = new File([blob], `clipboard.${imageType.split('/')[1] || 'png'}`, { type: imageType });
            out.push({
              id: crypto.randomUUID(),
              kind: 'image',
              name: file.name,
              size: file.size,
              file,
              preview: URL.createObjectURL(blob),
            });
            continue;
          }
          if (item.types.includes('text/plain')) {
            const text = await (await item.getType('text/plain')).text();
            if (!text.trim()) continue;
            const isUrl = /^https?:\/\/\S+$/i.test(text.trim());
            const looksLikeCode = /[{};=]|^\s*(function|const|class|def|import)\b/m.test(text);
            out.push({
              id: crypto.randomUUID(),
              kind: isUrl ? 'url' : looksLikeCode ? 'code' : 'text',
              name: isUrl ? text.trim() : `Pasted ${looksLikeCode ? 'code' : 'text'}`,
              text,
            });
          }
        }

        if (out.length) {
          onAttach(out);
          close();
          return;
        }
      }

      const text = await navigator.clipboard?.readText?.();
      if (text?.trim()) {
        onAttach([{ id: crypto.randomUUID(), kind: 'text', name: 'Pasted text', text }]);
        close();
      } else {
        setNote('Clipboard is empty.');
      }
    } catch (e) {
      setNote(`Clipboard unavailable — ${(e as Error).message}`);
    }
  };

  return (
    /* The composer wraps this and focuses its textarea on any click, which
       switches views and remounts the menu before it can open. Containing the
       events here keeps the menu independent of that behaviour. */
    <div
      className="pm-root"
      ref={rootRef}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button
        className={`pm-trigger ${open ? 'is-open' : ''}`}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Add to conversation"
        title="Add to conversation"
        type="button"
      >
        <Plus size={18} strokeWidth={1.5} />
      </button>

      {imageMode && (
        <span className="pm-chip pm-chip--image">
          <ImagePlus size={12} />
          {IMAGE_LABEL[imageMode]}
          <button onClick={() => onImageMode?.(null)} aria-label="Turn off image generation" type="button">
            <X size={11} />
          </button>
        </span>
      )}

      {webSearch && (
        <span className="pm-chip">
          <Globe size={12} />
          Web Search Enabled
          <button onClick={() => onToggleWebSearch(false)} aria-label="Disable web search" type="button">
            <X size={11} />
          </button>
        </span>
      )}

      {open && (
        <div className="pm-pop" role="menu">
          {panel === 'root' && (
            <>
              <button className="pm-item jelly-item" role="menuitem" onClick={() => fileRef.current?.click()}>
                <FileText size={15} /> <span>Upload File</span>
              </button>
              <button className="pm-item jelly-item" role="menuitem" onClick={() => folderRef.current?.click()}>
                <Folder size={15} /> <span>Upload Folder</span>
              </button>
              <button
                className={`pm-item ${webSearch ? 'is-on' : ''}`}
                role="menuitem"
                onClick={() => { onToggleWebSearch(!webSearch); close(); }}
              >
                <Globe size={15} /> <span>Web Search</span>
                {webSearch && <Check size={14} className="pm-tick" />}
              </button>
              {onImageMode && (
                <button
                  className={`pm-item jelly-item ${imageMode ? 'is-on' : ''}`}
                  role="menuitem"
                  onClick={() => setPanel('image')}
                >
                  <ImagePlus size={15} /> <span>Create Image</span>
                  {imageMode ? <Check size={14} className="pm-tick" /> : <ChevronRight size={14} className="pm-more" />}
                </button>
              )}
              <button className="pm-item jelly-item" role="menuitem" onClick={pasteClipboard}>
                <Clipboard size={15} /> <span>Paste Clipboard</span>
              </button>
              <button
                className="pm-item jelly-item"
                role="menuitem"
                onClick={() => { onOpenIntegrations?.(); close(); }}
              >
                <Link2 size={15} /> <span>Connect Apps</span>
                <ChevronRight size={14} className="pm-more" />
              </button>
              <button className="pm-item jelly-item" role="menuitem" onClick={() => setPanel('more')}>
                <MoreHorizontal size={15} /> <span>More</span>
                <ChevronRight size={14} className="pm-more" />
              </button>
              {note && <div className="pm-note">{note}</div>}
            </>
          )}

          {panel === 'image' && (
            <>
              <div className="pm-head">
                <button onClick={() => setPanel('root')} aria-label="Back" type="button"><ArrowLeft size={14} /></button>
                <span>Create Image</span>
              </div>
              {IMAGE_MODES.map(({ id, label, hint, Icon }) => (
                <button
                  key={id}
                  className={`pm-item pm-item--tall ${imageMode === id ? 'is-on' : ''}`}
                  role="menuitemradio"
                  aria-checked={imageMode === id}
                  onClick={() => { onImageMode?.(id); close(); }}
                >
                  <Icon size={15} />
                  <span className="pm-item-text"><b>{label}</b><small>{hint}</small></span>
                  {imageMode === id && <Check size={14} className="pm-tick" />}
                </button>
              ))}
              {imageMode && (
                <button className="pm-item" role="menuitem" onClick={() => { onImageMode?.(null); close(); }}>
                  <X size={15} /> <span>Turn off</span>
                </button>
              )}
            </>
          )}

          {panel === 'more' && (
            <>
              <div className="pm-head">
                <button onClick={() => setPanel('root')} aria-label="Back" type="button"><ArrowLeft size={14} /></button>
                <span>More</span>
              </div>
              <button className="pm-item" role="menuitem" onClick={exportChat}>
                <Download size={15} /> <span>Export chat</span>
              </button>
              <button className="pm-item" role="menuitem" onClick={copyChat}>
                <Copy size={15} /> <span>Copy chat</span>
              </button>
              <button className="pm-item" role="menuitem" onClick={() => { onOpenSettings?.(); close(); }}>
                <Settings size={15} /> <span>Settings</span>
              </button>
              {note && <div className="pm-note">{note}</div>}
            </>
          )}
        </div>
      )}

      <input
        ref={fileRef}
        type="file"
        multiple
        hidden
        onChange={(e) => { takeFiles(e.target.files); e.target.value = ''; }}
      />
      <input
        ref={folderRef}
        type="file"
        hidden
        multiple
        // Non-standard but supported everywhere this app runs.
        {...{ webkitdirectory: '', directory: '' } as Record<string, string>}
        onChange={(e) => { takeFiles(e.target.files, true); e.target.value = ''; }}
      />
    </div>
  );
}
