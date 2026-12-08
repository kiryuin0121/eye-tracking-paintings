// One Euro Filter: 止まっているときは強くなめらかにし、速く動いたときは遅れを減らすフィルター。
// 速さに応じて、ローパスフィルターの「どこから下の周波数を通すか（cutoff）」を変える。
// 参考: Casiez, Roussel, Vogel (2012) "1€ Filter"
export class OneEuroFilter {
  private value: number | null = null;
  private derivative = 0;
  private lastTime: number | null = null;

  constructor(
    // 止まっているときのなめらかさ（小さいほど強くなめらか）
    private minCutoff = 1,
    // 速く動いたときに、どれだけ遅れを減らすか
    private beta = 0.02,
    private derivativeCutoff = 1,
  ) {}

  private static alpha(cutoff: number, dt: number) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  filter(input: number, timeSec: number): number {
    if (this.value === null || this.lastTime === null) {
      this.value = input;
      this.lastTime = timeSec;
      return input;
    }
    const dt = Math.max(timeSec - this.lastTime, 1e-3);
    this.lastTime = timeSec;

    const rawDerivative = (input - this.value) / dt;
    this.derivative +=
      OneEuroFilter.alpha(this.derivativeCutoff, dt) *
      (rawDerivative - this.derivative);

    const cutoff = this.minCutoff + this.beta * Math.abs(this.derivative);
    this.value += OneEuroFilter.alpha(cutoff, dt) * (input - this.value);
    return this.value;
  }

  reset() {
    this.value = null;
    this.lastTime = null;
    this.derivative = 0;
  }
}
