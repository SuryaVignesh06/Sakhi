// src/widget/stt-provider.js — SttProvider Adapter (Backend Local/Online PCM STT + Optional Whisper + WebSpeech)
import { fixName } from '../../server/src/audio/wakeWord.ts';

function resolveApiBase() {
  if (typeof window !== 'undefined') {
    if (window.__SAKHI_API_BASE__) return String(window.__SAKHI_API_BASE__).replace(/\/$/, '');
    const host = window.location.hostname;
    if (host && host !== 'localhost' && host !== '127.0.0.1') return `http://${host}:3007`;
  }
  return 'http://localhost:3007';
}

function encodeWav16k(float32Pcm, sampleRate = 16000) {
  const numSamples = float32Pcm.length;
  const buf = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buf);
  const writeStr = (off, str) => { for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i)); };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, float32Pcm[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

export class SttProvider {
  constructor({ engine = 'fast', language = 'en-IN', whisperEndpoint = '', whisperKey = '' } = {}) {
    this.engine = engine; // 'fast' | 'accurate'
    this.language = language;
    this.whisperEndpoint = whisperEndpoint;
    this.whisperKey = whisperKey;
    this.rec = null;
    this.webSpeechBroken = false;
    this.apiBase = resolveApiBase();
  }

  configure(opts = {}) {
    Object.assign(this, opts);
  }

  /**
   * Fast mode: browser SpeechRecognition when available (Chrome/Edge), auto-disables on Electron network error
   * because Electron routes voice PCM directly through transcribeBackendPcm().
   */
  startLivePartials({ onInterim, onFinal, onError } = {}) {
    const SR = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
    if (!SR || this.webSpeechBroken) return () => {};
    try {
      const rec = new SR();
      rec.continuous = false;
      rec.interimResults = true;
      rec.lang = this.language || 'en-IN';
      rec.onresult = (e) => {
        let interim = '';
        let final = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const txt = e.results[i][0]?.transcript || '';
          if (e.results[i].isFinal) final += txt;
          else interim += txt;
        }
        if (interim) onInterim?.(fixName(interim.trim()));
        if (final) onFinal?.(fixName(final.trim()));
      };
      rec.onerror = (ev) => {
        const code = ev?.error || 'stt_error';
        if (code === 'network' || code === 'service-not-allowed' || code === 'not-allowed') {
          this.webSpeechBroken = true;
          try { rec.stop(); } catch {}
          return;
        }
        onError?.(code);
      };
      rec.start();
      this.rec = rec;
      return () => { try { rec.stop(); } catch {} };
    } catch {
      this.webSpeechBroken = true;
      return () => {};
    }
  }

  /**
   * Local / Online Sakhi Backend PCM STT (16kHz float32 raw PCM -> /api/stt?engine=online)
   */
  async transcribeBackendPcm(float32Pcm, engine = 'online') {
    if (!float32Pcm || float32Pcm.length < 4000) return '';
    const res = await fetch(`${this.apiBase}/api/stt?engine=${encodeURIComponent(engine)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: float32Pcm.buffer.slice(float32Pcm.byteOffset, float32Pcm.byteOffset + float32Pcm.byteLength)
    });
    if (!res.ok) throw new Error(`STT HTTP ${res.status}`);
    const data = await res.json();
    return fixName(String(data?.text || '').trim());
  }

  /**
   * Accurate mode: re-transcribe completed PCM buffer via local whisper.cpp / OpenAI Whisper endpoint, or backend
   */
  async transcribeAccurate(float32Pcm, sampleRate = 16000) {
    if (!float32Pcm || !float32Pcm.length) return '';
    if (!this.whisperEndpoint) {
      return this.transcribeBackendPcm(float32Pcm, 'online');
    }

    const wavBlob = encodeWav16k(float32Pcm, sampleRate);
    const fd = new FormData();
    fd.append('file', wavBlob, 'utterance.wav');
    fd.append('model', 'whisper-1');
    if (this.language) fd.append('language', this.language.split('-')[0]);

    const headers = {};
    if (this.whisperKey) headers.Authorization = `Bearer ${this.whisperKey}`;

    const res = await fetch(this.whisperEndpoint, { method: 'POST', headers, body: fd });
    if (!res.ok) throw new Error(`STT HTTP ${res.status}`);
    const data = await res.json();
    return fixName(String(data?.text || '').trim());
  }
}
