import './glass-materials.css';

export type DesktopBackdrop = { url: string; x: number; y: number; width: number; height: number };

export default function DesktopGlass({
  active = true,
  borderRadius = 32
}: {
  backdrop?: DesktopBackdrop | null;
  active?: boolean;
  borderRadius?: number;
}) {
  return (
    <div
      className={`desktop-glass-material is-live ${active ? 'is-active' : ''}`}
      style={{ borderRadius }}
      aria-hidden="true"
    >
      <div className="desktop-glass-smooth" style={{ borderRadius }} />
      <span className="desktop-glass-tint" style={{ borderRadius }} />
    </div>
  );
}
