// Capture on the audio rendering thread. Transfer batches rather than posting
// every 128-sample render quantum to the application's UI thread.
class SakhiCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(1024);
    this.at = 0;
  }
  process(inputs) {
    const samples = inputs[0]?.[0];
    if (samples) {
      for (let i = 0; i < samples.length; i++) {
        this.buffer[this.at++] = samples[i];
        if (this.at === this.buffer.length) {
          this.port.postMessage(this.buffer, [this.buffer.buffer]);
          this.buffer = new Float32Array(1024);
          this.at = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('sakhi-capture', SakhiCapture);
