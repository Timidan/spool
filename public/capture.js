// Collect mono samples without playing the microphone back through the speakers.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new Int16Array(2048);
    this.used = 0;
    this.port.onmessage = () => {
      this.port.postMessage(this.chunk.slice(0, this.used));
      this.port.postMessage(null);
    };
  }

  process(inputs) {
    const mono = inputs[0][0];
    if (!mono) return true;
    for (const sample of mono) {
      this.chunk[this.used++] = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));
      if (this.used === this.chunk.length) {
        this.port.postMessage(this.chunk);
        this.used = 0;
      }
    }
    return true;
  }
}
registerProcessor('spool-capture', Capture);
