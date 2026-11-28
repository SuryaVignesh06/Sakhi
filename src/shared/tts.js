// tts.js — Local Read Aloud with sentence chunking & highlight (SPEC B6)

export class LocalTTS {
  constructor() {
    this.synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
    this.sentences = [];
    this.currentIndex = 0;
    this.rate = 1.0;
    this.speaking = false;
    this.paused = false;
    this.onSentenceChange = null;
    this.onEnd = null;
  }

  speak(text, { onSentenceChange = null, onEnd = null, rate = 1.0 } = {}) {
    if (!this.synth) return;
    this.stop();

    this.onSentenceChange = onSentenceChange;
    this.onEnd = onEnd;
    this.rate = rate;

    // Sentence splitting regex (Chromium stops utterances > ~200 chars)
    this.sentences = text
      .replace(/([.?!])\s+(?=[A-Z0-9])/g, '$1|')
      .split('|')
      .map(s => s.trim())
      .filter(Boolean);

    this.currentIndex = 0;
    this.speaking = true;
    this.paused = false;
    this._playNext();
  }

  _playNext() {
    if (!this.speaking || this.paused) return;
    if (this.currentIndex >= this.sentences.length) {
      this.speaking = false;
      if (this.onEnd) this.onEnd();
      return;
    }

    const sentence = this.sentences[this.currentIndex];
    if (this.onSentenceChange) this.onSentenceChange(this.currentIndex, sentence);

    const u = new SpeechSynthesisUtterance(sentence);
    u.rate = this.rate;
    u.onend = () => {
      this.currentIndex++;
      this._playNext();
    };
    u.onerror = (e) => {
      console.warn('[TTS error]', e);
      this.currentIndex++;
      this._playNext();
    };

    this.synth.speak(u);
  }

  pause() {
    if (!this.speaking || this.paused) return;
    this.paused = true;
    this.synth?.pause();
  }

  resume() {
    if (!this.speaking || !this.paused) return;
    this.paused = false;
    this.synth?.resume();
  }

  stop() {
    this.speaking = false;
    this.paused = false;
    this.currentIndex = 0;
    this.synth?.cancel();
  }

  setRate(r) {
    this.rate = Math.max(0.7, Math.min(2.0, r));
  }
}

export const tts = new LocalTTS();
