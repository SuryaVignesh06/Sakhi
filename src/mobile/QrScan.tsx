import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import jsQR from 'jsqr';

/**
 * Reads the pairing QR off the computer's screen with the phone's camera,
 * inside the app.
 *
 * The phone's own camera app cannot do this for the installed app: it opens
 * the QR's link in the browser, which pairs the browser, not Sakhi. Here one
 * scan gives the app both things it needs — the computer's address and the
 * code.
 *
 * Decoding uses the platform's BarcodeDetector where there is one and the
 * jsQR decoder otherwise, on a small copy of the frame a few times a second.
 */

type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };

export function QrScan({ onResult, onClose }: { onResult: (text: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const done = useRef(false);
  /* Read through a ref: a parent re-render must not restart the camera. */
  const onResultRef = useRef(onResult);
  onResultRef.current = onResult;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopped = false;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    /* Decoded in JavaScript only. The platform BarcodeDetector is not used:
       inside an Android WebView it depends on a Google Play module that is
       missing on many phones, and asking it to read a frame there can take
       the whole app down the moment the camera opens. */
    const detector = null as Detector | null;

    const found = (text: string) => {
      if (done.current || !text) return;
      done.current = true;
      try { navigator.vibrate?.(20); } catch { /* not supported */ }
      onResultRef.current(text);
    };

    const scan = async () => {
      if (stopped || done.current) return;
      const v = video.current;
      if (v && v.readyState >= 2 && v.videoWidth && ctx) {
        try {
          if (detector) {
            const codes = await detector.detect(v);
            if (codes[0]?.rawValue) { found(codes[0].rawValue); return; }
          } else {
            const scale = Math.min(1, 640 / v.videoWidth);
            canvas.width = Math.round(v.videoWidth * scale);
            canvas.height = Math.round(v.videoHeight * scale);
            ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
            const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
            if (code?.data) { found(code.data); return; }
          }
        } catch { /* a bad frame; try the next */ }
      }
      timer = window.setTimeout(() => void scan(), 160);
    };

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
        const v = video.current;
        if (!v) return;
        v.srcObject = stream;
        await v.play().catch(() => {});
        void scan();
      } catch {
        setError('Sakhi could not use the camera. Allow camera access for Sakhi in the phone’s settings, or type the code instead.');
      }
    })();

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <div className="mb-scan" role="dialog" aria-label="Scan the QR code">
      <video ref={video} className="mb-scan-video" playsInline muted />
      <div className="mb-scan-frame" aria-hidden="true"><i /><i /><i /><i /></div>
      <p className="mb-scan-hint">{error ?? 'Point at the QR code on your computer'}</p>
      <button type="button" className="mb-scan-close" onClick={onClose} aria-label="Close the scanner">
        <X size={20} strokeWidth={1.8} />
      </button>
    </div>
  );
}

/** The computer's address and the code, read out of the pairing link. */
/**
 * Reads a pairing QR: `sakhi://pair?h=<addresses>&p=<port>&c=<code>&k=<key>`.
 *
 * The key is the point. It is the desktop's public key, read off its screen
 * by this phone's camera — a path nobody on the wifi can alter — and every
 * connection afterwards must be proved against it.
 */
export function readPairingLink(text: string): { origins: string[]; code: string; key: string } | null {
  /* Two spellings of the same link: the app's own, and the web address the QR
     shows so that an ordinary phone camera has something to open. */
  const t = text.trim();
  const m = t.match(/^sakhi:\/\/pair\?(.+)$/) ?? t.match(/^https?:\/\/[^/\s]+\/pair[#?](.+)$/);
  if (!m) return null;
  const q = new URLSearchParams(m[1]);
  const code = (q.get('c') ?? '').replace(/\D/g, '');
  const key = q.get('k') ?? '';
  const port = Number(q.get('p'));
  const hosts = (q.get('h') ?? '').split(',').filter((h) => /^[0-9a-fA-F.:]{3,45}$/.test(h));
  if (code.length !== 6 || !/^[\w-]{80,100}$/.test(key) || !Number.isInteger(port) || port < 1 || port > 65535 || !hosts.length) return null;
  return { origins: hosts.map((h) => `http://${h.includes(':') ? `[${h}]` : h}:${port}`), code, key };
}

export default QrScan;
