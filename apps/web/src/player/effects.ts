export const presets = {
  原声: [0, 0, 0],
  人声贴耳: [-1, 4, 1],
  柔和助眠: [3, -1, -4],
  降齿音: [0, 0, -7],
};
export class Effects {
  context?: AudioContext;
  bands: BiquadFilterNode[] = [];
  pan?: StereoPannerNode;
  volume?: GainNode;
  fade?: GainNode;
  attempted = false;
  values = [0, 0, 0, 0, 1];
  constructor(private audio: HTMLAudioElement) {}
  unlock() {
    if (!this.attempted) {
      this.attempted = true;
      try {
        const ctx = new AudioContext();
        this.bands = [120, 1000, 8000].map((hz, i) => {
          const f = ctx.createBiquadFilter();
          f.type = i === 0 ? "lowshelf" : i === 1 ? "peaking" : "highshelf";
          f.frequency.value = hz;
          return f;
        });
        const pan = ctx.createStereoPanner(),
          volume = ctx.createGain(),
          fade = ctx.createGain();
        const [low, mid, high] = this.bands;
        low
          .connect(mid)
          .connect(high)
          .connect(pan)
          .connect(volume)
          .connect(fade)
          .connect(ctx.destination);
        ctx.createMediaElementSource(this.audio).connect(low);
        Object.assign(this, { context: ctx, pan, volume, fade });
        this.apply();
      } catch {
        this.bands = [];
      }
    }
    void this.context?.resume().catch(() => {});
  }
  apply() {
    this.bands.forEach((f, i) => (f.gain.value = this.values[i]));
    if (this.pan && this.volume) {
      this.pan.pan.value = this.values[3];
      this.volume.gain.value = this.values[4];
    } else this.audio.volume = Math.min(1, this.values[4]);
  }
  ramp(value: number, remaining: number, fadeSeconds = 0) {
    if (!this.fade || !this.context) {
      this.audio.volume = Math.min(1, this.values[4]) * value;
      return;
    }
    const param = this.fade.gain,
      t = this.context.currentTime;
    param.cancelScheduledValues(t);
    param.setValueAtTime(value, t);
    if (remaining > 0) {
      param.setValueAtTime(value, t + Math.max(0, remaining - fadeSeconds));
      if (fadeSeconds > 0) param.linearRampToValueAtTime(0, t + remaining);
      else param.setValueAtTime(0, t + remaining);
    }
  }
}
