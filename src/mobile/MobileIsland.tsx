import { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Bell, Monitor, Loader2, X, WifiOff } from 'lucide-react';
import { MediaArt, MediaBeat, WidgetMediaPanel, useWidgetMedia } from '../components/WidgetMedia';
import type { WorkspaceApi } from '../connect/useWorkspace';
import { usePhoneMedia } from './usePhoneMedia';
import { useSystemIsland } from './useSystemIsland';
import './MobileIsland.css';

export default function MobileIsland({ ws, paired, notice, dismissNotice, activity }: {
  ws: WorkspaceApi; paired: boolean; notice: string | null; dismissNotice: () => void; activity: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [permissionError, setPermissionError] = useState('');
  const phone = usePhoneMedia();
  const connected = paired && ws.connection === 'online' && Boolean(ws.desktop?.online);
  const desktop = useWidgetMedia(connected);
  const media = phone.media.active ? phone.media : desktop;
  const source = phone.media.active ? 'This phone' : 'Desktop';
  const notifications = (phone.notifications ?? []).filter(item => !dismissed.includes(item.id)).slice().reverse();
  const work = activity || ws.liveActions[0]?.statusText || ws.liveActions[0]?.title;
  const system = useSystemIsland(work || null);
  const recentNotice = notifications.find(item => Date.now() - item.at < 7000);
  const label = notice || recentNotice?.title || work || (connected ? 'Desktop connected' : paired ? 'Desktop offline' : 'Pair your desktop');
  const showMusic = media.active && !notice && !recentNotice && !work;
  const reduced = useReducedMotion();
  const toggle = () => setOpen(value => !value);
  return <div className="mi-host">
    <motion.section className={`mi-island ${open ? 'is-open' : ''}`} initial={false}
      animate={{ width: open ? 'calc(100% - 28px)' : showMusic ? '130px' : '230px' }}
      transition={reduced ? { duration: 0 } : { type: 'spring', stiffness: 280, damping: 29, mass: .8 }}
      aria-label="Sakhi dynamic island" onKeyDown={event => { if (event.key === 'Escape') setOpen(false); }}>
      <div className="mi-compact">
        <button onClick={toggle} aria-label={open ? 'Collapse island' : 'Expand island'} aria-expanded={open}>
          {showMusic ? <MediaArt media={media} /> : work ? <Loader2 className="mi-spin" size={18} /> : connected ? <Monitor size={18} /> : <WifiOff size={18} />}
        </button>
        <span className="mi-middle" role="status">{showMusic ? '' : label}</span>
        <button onClick={toggle} aria-label={showMusic ? 'Show music controls' : 'Show notifications and desktop status'} aria-expanded={open}>
          {showMusic ? <MediaBeat playing={media.status === 'Playing'} /> : <><Bell size={17} />{notifications.length > 0 && <i className="mi-notice-dot" />}</>}
        </button>
      </div>
      <AnimatePresence initial={false}>
        {open && <motion.div className="mi-details" key="details" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={reduced ? { duration: 0 } : { type: 'spring', stiffness: 280, damping: 30 }}>
          <div className="mi-details-in">
            {media.active && <WidgetMediaPanel media={media} origin={source} onControl={phone.media.active ? phone.control : undefined} />}
            <div className={`mi-connection ${connected ? 'is-connected' : ''}`}><Monitor size={16} /><span>{ws.desktop?.name || 'Desktop'}<small>{connected ? 'Connected' : paired ? 'Offline — reconnecting automatically' : 'Pair your desktop to connect'}</small></span><i /></div>
            {work && <div className="mi-work" role="status"><Loader2 className="mi-spin" size={16} /><span>{work}</span></div>}
            {ws.liveActions.slice(1, 4).map(action => <div className="mi-work" key={action.id}>{action.statusText || action.title}</div>)}
            {notice && <div className="mi-notification" role="alert"><Bell size={16} /><p>{notice}</p><button onClick={dismissNotice} aria-label="Dismiss desktop notification"><X size={14} /></button></div>}
            {notifications.map(item => <div className="mi-notification" key={item.id}><Bell size={16} /><p><strong>{item.title}</strong><span>{item.text}</span></p><button onClick={() => setDismissed(ids => [...ids.slice(-19), item.id])} aria-label="Dismiss notification preview"><X size={14} /></button></div>)}
            {!notice && !notifications.length && <span className="mi-empty">No new notifications</span>}
            {phone.supported && !phone.allowed && <div className="mi-permission"><p>Enable Android notification access for this phone’s music and notification previews. Previews stay on this phone.</p><button onClick={() => { void phone.enable().catch(() => setPermissionError('Could not open Android notification settings.')); }}>Enable phone music and notifications</button></div>}
            {system.supported && <div className="mi-permission"><p>Show Sakhi around the camera cutout while using other apps. Allow “Display over other apps” in Android, then return here.</p><button onClick={() => void system.toggle()}>{system.enabled && system.allowed ? 'Turn off system island' : 'Enable system island'}</button></div>}
            {system.error && <p className="mi-empty" role="status">{system.error}</p>}
            {(phone.error || permissionError) && <p className="mi-empty" role="status">{permissionError || phone.error}</p>}
          </div>
        </motion.div>}
      </AnimatePresence>
    </motion.section>
  </div>;
}
