import type { ChannelMode, EqBand, FxModuleState } from '../types/dsp';
import { clamp } from './biquadMath';

export type MonitorSourceType =
  | 'off'
  | 'pink_noise'
  | 'warm_chord'
  | 'custom_file'
  | 'virtual_cable';

interface AudioContextWithSinkId extends AudioContext {
  setSinkId?: (sinkId: string) => Promise<void>;
}

type HTMLAudioElementWithSinkId = HTMLAudioElement & {
  setSinkId?: (sinkId: string) => Promise<void>;
};

class WebAudioDspEngine {
  private ctx: AudioContext | null = null;
  private sourceNode: AudioNode | null = null;
  private mediaStream: MediaStream | null = null;
  private mediaAudioEl: HTMLAudioElement | null = null;
  private mediaSourceNode: MediaElementAudioSourceNode | null = null;
  private objectUrl: string | null = null;

  private outputDeviceId: string = '';
  private sinkStreamDest: MediaStreamAudioDestinationNode | null = null;
  private sinkAudioEl: HTMLAudioElementWithSinkId | null = null;
  private usingElementSink: boolean = false;

  private masterSplitGain: GainNode | null = null;
  private wetPreGain: GainNode | null = null;
  private dryBypassGain: GainNode | null = null;
  private wetOutGain: GainNode | null = null;

  private splitter: ChannelSplitterNode | null = null;
  private merger: ChannelMergerNode | null = null;
  private eqNodesL: BiquadFilterNode[] = [];
  private eqNodesR: BiquadFilterNode[] = [];

  private hpfNode: BiquadFilterNode | null = null;
  private lpfNode: BiquadFilterNode | null = null;
  private tiltLowNode: BiquadFilterNode | null = null;
  private tiltHighNode: BiquadFilterNode | null = null;
  private deHarshNode: BiquadFilterNode | null = null;
  private shaperNode: WaveShaperNode | null = null;
  private compressorNode: DynamicsCompressorNode | null = null;
  private limiterNode: DynamicsCompressorNode | null = null;

  // Spatial M/S Width & Crossfeed
  private msSplitter: ChannelSplitterNode | null = null;
  private msMerger: ChannelMergerNode | null = null;
  private midGain: GainNode | null = null;
  private sideGain: GainNode | null = null;
  private crossfeedDelayL: DelayNode | null = null;
  private crossfeedDelayR: DelayNode | null = null;
  private crossfeedFilterL: BiquadFilterNode | null = null;
  private crossfeedFilterR: BiquadFilterNode | null = null;
  private crossfeedGainL: GainNode | null = null;
  private crossfeedGainR: GainNode | null = null;

  // Delay & Reverb parallel sends
  private delayNodeL: DelayNode | null = null;
  private delayNodeR: DelayNode | null = null;
  private delayFeedback: GainNode | null = null;
  private delayMix: GainNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbDamp: BiquadFilterNode | null = null;
  private reverbMix: GainNode | null = null;

  private pannerNode: StereoPannerNode | null = null;
  private trimGain: GainNode | null = null;
  private inputAnalyser: AnalyserNode | null = null;
  private analyser: AnalyserNode | null = null;
  private levelScratch: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(256 * 4));

  private currentSource: MonitorSourceType = 'off';
  private currentFileName: string | null = null;
  private chordTimer: number | null = null;
  private chordOscs: OscillatorNode[] = [];
  private probedSampleRate: number | null = null;
  private lastReverbSig: string = '';

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.buildGraph(this.ctx);
      if (this.outputDeviceId) {
        void this.applySinkId(this.ctx, this.outputDeviceId);
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private async applySinkId(ctx: AudioContext, deviceId: string): Promise<{ ok: boolean; error?: string }> {
    const sinkTarget = deviceId === 'default' ? '' : deviceId;
    const sinkCtx = ctx as AudioContextWithSinkId;

    if (typeof sinkCtx.setSinkId === 'function') {
      try {
        if (this.usingElementSink && this.analyser) {
          this.switchOutputToDirectDestination(ctx);
        }
        await sinkCtx.setSinkId(sinkTarget);
        return { ok: true };
      } catch (err) {
        // Fall through to HTMLAudioElement.setSinkId fallback if available
        if (!this.canUseElementSink()) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : '出力デバイスの切替に失敗しました',
          };
        }
      }
    }

    if (this.canUseElementSink() && this.analyser) {
      try {
        this.switchOutputToElementSink(ctx);
        if (this.sinkAudioEl?.setSinkId) {
          await this.sinkAudioEl.setSinkId(sinkTarget);
          await this.sinkAudioEl.play().catch(() => {});
          return { ok: true };
        }
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : '出力デバイスの切替に失敗しました',
        };
      }
    }

    return {
      ok: false,
      error: 'このブラウザ環境は出力デバイス切替 (setSinkId) に対応していません',
    };
  }

  private canUseElementSink(): boolean {
    if (typeof HTMLAudioElement === 'undefined') return false;
    return typeof (HTMLAudioElement.prototype as HTMLAudioElementWithSinkId).setSinkId === 'function';
  }

  private switchOutputToDirectDestination(ctx: AudioContext): void {
    if (!this.analyser) return;
    try {
      this.analyser.disconnect();
    } catch {
      // ignore
    }
    this.analyser.connect(ctx.destination);
    if (this.sinkAudioEl) {
      this.sinkAudioEl.pause();
      this.sinkAudioEl.srcObject = null;
    }
    this.usingElementSink = false;
  }

  private switchOutputToElementSink(ctx: AudioContext): void {
    if (!this.analyser) return;
    if (!this.sinkStreamDest) {
      this.sinkStreamDest = ctx.createMediaStreamDestination();
    }
    if (!this.sinkAudioEl) {
      this.sinkAudioEl = new Audio() as HTMLAudioElementWithSinkId;
      this.sinkAudioEl.autoplay = true;
    }
    try {
      this.analyser.disconnect();
    } catch {
      // ignore
    }
    this.analyser.connect(this.sinkStreamDest);
    this.sinkAudioEl.srcObject = this.sinkStreamDest.stream;
    this.usingElementSink = true;
  }

  private makeTubeCurve(driveAmount: number): Float32Array<ArrayBuffer> {
    const samples = 1024;
    const buffer = new ArrayBuffer(samples * 4);
    const curve = new Float32Array(buffer);
    const k = 1 + (driveAmount / 100) * 18;
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / samples - 1;
      curve[i] = ((3 + k) * x * 20 * (Math.PI / 180)) / (Math.PI + k * Math.abs(x));
    }
    return curve;
  }

  private makeImpulseResponse(ctx: AudioContext, decaySec: number): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate * clamp(decaySec, 0.2, 5.0)));
    const ir = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = ir.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        const env = Math.pow(1 - i / length, 2.4);
        data[i] = (Math.random() * 2 - 1) * env * 0.45;
      }
    }
    return ir;
  }

  private buildGraph(ctx: AudioContext): void {
    this.masterSplitGain = ctx.createGain();
    this.masterSplitGain.gain.value = 1.0;
    // Ensure mono inputs upmix cleanly to stereo L/R so both EQ channels always process audio
    this.masterSplitGain.channelCount = 2;
    this.masterSplitGain.channelCountMode = 'explicit';
    this.masterSplitGain.channelInterpretation = 'speakers';

    this.dryBypassGain = ctx.createGain();
    this.dryBypassGain.gain.value = 0;

    this.wetPreGain = ctx.createGain();
    this.wetPreGain.gain.value = 1;
    this.wetPreGain.channelCount = 2;
    this.wetPreGain.channelCountMode = 'explicit';

    this.wetOutGain = ctx.createGain();
    this.wetOutGain.gain.value = 1;

    this.splitter = ctx.createChannelSplitter(2);
    this.merger = ctx.createChannelMerger(2);

    this.eqNodesL = Array.from({ length: 32 }, () => {
      const f = ctx.createBiquadFilter();
      f.type = 'peaking';
      f.frequency.value = 1000;
      f.Q.value = 1.41;
      f.gain.value = 0;
      return f;
    });

    this.eqNodesR = Array.from({ length: 32 }, () => {
      const f = ctx.createBiquadFilter();
      f.type = 'peaking';
      f.frequency.value = 1000;
      f.Q.value = 1.41;
      f.gain.value = 0;
      return f;
    });

    this.hpfNode = ctx.createBiquadFilter();
    this.hpfNode.type = 'highpass';
    this.hpfNode.frequency.value = 15;

    this.lpfNode = ctx.createBiquadFilter();
    this.lpfNode.type = 'lowpass';
    this.lpfNode.frequency.value = 20000;

    this.tiltLowNode = ctx.createBiquadFilter();
    this.tiltLowNode.type = 'lowshelf';
    this.tiltLowNode.frequency.value = 1000;
    this.tiltLowNode.gain.value = 0;

    this.tiltHighNode = ctx.createBiquadFilter();
    this.tiltHighNode.type = 'highshelf';
    this.tiltHighNode.frequency.value = 1000;
    this.tiltHighNode.gain.value = 0;

    this.deHarshNode = ctx.createBiquadFilter();
    this.deHarshNode.type = 'peaking';
    this.deHarshNode.frequency.value = 3600;
    this.deHarshNode.Q.value = 2.0;
    this.deHarshNode.gain.value = 0;

    this.shaperNode = ctx.createWaveShaper();
    this.shaperNode.oversample = '2x';
    this.shaperNode.curve = this.makeTubeCurve(0);

    this.compressorNode = ctx.createDynamicsCompressor();
    this.compressorNode.threshold.value = 0;
    this.compressorNode.ratio.value = 1;

    this.limiterNode = ctx.createDynamicsCompressor();
    this.limiterNode.threshold.value = -0.3;
    this.limiterNode.ratio.value = 20;
    this.limiterNode.attack.value = 0.002;
    this.limiterNode.release.value = 0.08;

    // Crossfeed + Width stage
    this.msSplitter = ctx.createChannelSplitter(2);
    this.msMerger = ctx.createChannelMerger(2);
    this.midGain = ctx.createGain();
    this.midGain.gain.value = 1;
    this.sideGain = ctx.createGain();
    this.sideGain.gain.value = 1;

    this.crossfeedDelayL = ctx.createDelay(0.05);
    this.crossfeedDelayL.delayTime.value = 0.0003;
    this.crossfeedDelayR = ctx.createDelay(0.05);
    this.crossfeedDelayR.delayTime.value = 0.0003;
    this.crossfeedFilterL = ctx.createBiquadFilter();
    this.crossfeedFilterL.type = 'lowpass';
    this.crossfeedFilterL.frequency.value = 720;
    this.crossfeedFilterR = ctx.createBiquadFilter();
    this.crossfeedFilterR.type = 'lowpass';
    this.crossfeedFilterR.frequency.value = 720;
    this.crossfeedGainL = ctx.createGain();
    this.crossfeedGainL.gain.value = 0;
    this.crossfeedGainR = ctx.createGain();
    this.crossfeedGainR.gain.value = 0;

    // Stereo Delay send
    this.delayNodeL = ctx.createDelay(1.0);
    this.delayNodeL.delayTime.value = 0.14;
    this.delayNodeR = ctx.createDelay(1.0);
    this.delayNodeR.delayTime.value = 0.21;
    this.delayFeedback = ctx.createGain();
    this.delayFeedback.gain.value = 0;
    this.delayMix = ctx.createGain();
    this.delayMix.gain.value = 0;

    // Reverb send
    this.reverbNode = ctx.createConvolver();
    this.reverbNode.buffer = this.makeImpulseResponse(ctx, 1.1);
    this.lastReverbSig = '1.1';
    this.reverbDamp = ctx.createBiquadFilter();
    this.reverbDamp.type = 'lowpass';
    this.reverbDamp.frequency.value = 8400;
    this.reverbMix = ctx.createGain();
    this.reverbMix.gain.value = 0;

    this.pannerNode = ctx.createStereoPanner();
    this.pannerNode.pan.value = 0;

    this.trimGain = ctx.createGain();
    this.trimGain.gain.value = 1;

    this.inputAnalyser = ctx.createAnalyser();
    this.inputAnalyser.fftSize = 256;

    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.analyser.smoothingTimeConstant = 0.78;

    // Input level tap
    this.masterSplitGain.connect(this.inputAnalyser);

    // Dry bypass path
    this.masterSplitGain.connect(this.dryBypassGain);
    this.dryBypassGain.connect(this.analyser);

    // Wet EQ path
    this.masterSplitGain.connect(this.wetPreGain);
    this.wetPreGain.connect(this.splitter);

    // L EQ chain
    this.splitter.connect(this.eqNodesL[0], 0);
    for (let i = 0; i < this.eqNodesL.length - 1; i++) {
      this.eqNodesL[i].connect(this.eqNodesL[i + 1]);
    }
    this.eqNodesL[this.eqNodesL.length - 1].connect(this.merger, 0, 0);

    // R EQ chain
    this.splitter.connect(this.eqNodesR[0], 1);
    for (let i = 0; i < this.eqNodesR.length - 1; i++) {
      this.eqNodesR[i].connect(this.eqNodesR[i + 1]);
    }
    this.eqNodesR[this.eqNodesR.length - 1].connect(this.merger, 0, 1);

    // Post-EQ serial FX chain
    this.merger.connect(this.hpfNode);
    this.hpfNode.connect(this.lpfNode);
    this.lpfNode.connect(this.tiltLowNode);
    this.tiltLowNode.connect(this.tiltHighNode);
    this.tiltHighNode.connect(this.deHarshNode);
    this.deHarshNode.connect(this.shaperNode);
    this.shaperNode.connect(this.compressorNode);
    this.compressorNode.connect(this.limiterNode);

    // M/S Width & Crossfeed matrix between limiterNode and spatial bus
    this.limiterNode.connect(this.msSplitter);
    // Direct M/S -> L/R reconstruction
    const lGain = ctx.createGain();
    const rGain = ctx.createGain();
    lGain.gain.value = 0.5;
    rGain.gain.value = 0.5;
    const invR = ctx.createGain();
    invR.gain.value = -0.5;
    const invSide = ctx.createGain();
    invSide.gain.value = -1;

    // M = 0.5*(L+R), S = 0.5*(L-R)
    this.msSplitter.connect(lGain, 0);
    this.msSplitter.connect(lGain, 1);
    lGain.connect(this.midGain);

    this.msSplitter.connect(rGain, 0);
    this.msSplitter.connect(invR, 1);
    rGain.connect(this.sideGain);
    invR.connect(this.sideGain);

    // L_out = M + S, R_out = M - S
    this.midGain.connect(this.msMerger, 0, 0);
    this.sideGain.connect(this.msMerger, 0, 0);
    this.midGain.connect(this.msMerger, 0, 1);
    this.sideGain.connect(invSide);
    invSide.connect(this.msMerger, 0, 1);

    // Crossfeed bleed (L -> R and R -> L)
    this.msSplitter.connect(this.crossfeedDelayL, 0);
    this.crossfeedDelayL.connect(this.crossfeedFilterL);
    this.crossfeedFilterL.connect(this.crossfeedGainL);
    this.crossfeedGainL.connect(this.msMerger, 0, 1);

    this.msSplitter.connect(this.crossfeedDelayR, 1);
    this.crossfeedDelayR.connect(this.crossfeedFilterR);
    this.crossfeedFilterR.connect(this.crossfeedGainR);
    this.crossfeedGainR.connect(this.msMerger, 0, 0);

    // Spatial bus -> Direct + Delay + Reverb -> Panner -> Trim
    this.msMerger.connect(this.pannerNode);

    this.msMerger.connect(this.delayNodeL);
    this.delayNodeL.connect(this.delayFeedback);
    this.delayFeedback.connect(this.delayNodeL);
    this.delayNodeL.connect(this.delayMix);
    this.delayMix.connect(this.pannerNode);

    this.msMerger.connect(this.reverbNode);
    this.reverbNode.connect(this.reverbDamp);
    this.reverbDamp.connect(this.reverbMix);
    this.reverbMix.connect(this.pannerNode);

    this.pannerNode.connect(this.trimGain);
    this.trimGain.connect(this.wetOutGain);
    this.wetOutGain.connect(this.analyser);
    this.analyser.connect(ctx.destination);
  }

  public updateDspState(params: {
    dspEnabled: boolean;
    preGainDb: number;
    chMode: ChannelMode;
    bandsL: EqBand[];
    bandsR: EqBand[];
    modules: FxModuleState[];
  }): void {
    if (!this.ctx || !this.wetPreGain || !this.wetOutGain || !this.dryBypassGain) return;
    const now = this.ctx.currentTime;

    if (params.dspEnabled) {
      this.wetOutGain.gain.setTargetAtTime(1, now, 0.015);
      this.dryBypassGain.gain.setTargetAtTime(0, now, 0.015);
    } else {
      this.wetOutGain.gain.setTargetAtTime(0, now, 0.015);
      this.dryBypassGain.gain.setTargetAtTime(1, now, 0.015);
    }

    const preLinear = Math.pow(10, clamp(params.preGainDb, -24, 12) / 20);
    this.wetPreGain.gain.setTargetAtTime(preLinear, now, 0.015);

    const activeR = params.bandsR;
    const nyquist = this.ctx.sampleRate * 0.48;

    for (let i = 0; i < this.eqNodesL.length; i++) {
      const bL = params.bandsL[i];
      if (bL) {
        this.eqNodesL[i].frequency.setTargetAtTime(clamp(bL.freqHz, 20, nyquist), now, 0.015);
        this.eqNodesL[i].Q.setTargetAtTime(clamp(bL.q, 0.2, 15), now, 0.015);
        this.eqNodesL[i].gain.setTargetAtTime(clamp(bL.gainDb, -20, 20), now, 0.015);
      } else {
        this.eqNodesL[i].gain.setTargetAtTime(0, now, 0.015);
      }
      const bR = activeR[i];
      if (bR) {
        this.eqNodesR[i].frequency.setTargetAtTime(clamp(bR.freqHz, 20, nyquist), now, 0.015);
        this.eqNodesR[i].Q.setTargetAtTime(clamp(bR.q, 0.2, 15), now, 0.015);
        this.eqNodesR[i].gain.setTargetAtTime(clamp(bR.gainDb, -20, 20), now, 0.015);
      } else {
        this.eqNodesR[i].gain.setTargetAtTime(0, now, 0.015);
      }
    }

    // Apply active FX modules
    let hpfFreq = 15;
    let lpfFreq = nyquist;
    let tiltDb = 0;
    let tiltPivot = 1000;
    let deHarshCenter = 3600;
    let deHarshGain = 0;
    let drive = 0;
    let compThresh = 0;
    let compRatio = 1;
    let compAttack = 0.015;
    let limThresh = -0.2;
    let midDb = 0;
    let sidePct = 100;
    let crossfeedPct = 0;
    let crossfeedCutoff = 720;
    let crossfeedDelayMs = 0.3;
    let delayTime = 0.14;
    let delayFb = 0;
    let delayWet = 0;
    let reverbDecay = 1.1;
    let reverbDampHz = 8400;
    let reverbWet = 0;
    let panVal = 0;
    let trimDb = 0;

    for (const mod of params.modules) {
      if (!mod.enabled) continue;
      if (mod.type === 'Subsonic HPF / LPF') {
        hpfFreq = Math.max(hpfFreq, mod.params.hpf ?? 24);
        lpfFreq = Math.min(lpfFreq, mod.params.lpf ?? nyquist);
      } else if (mod.type === 'Tilt Tone Control') {
        tiltDb += mod.params.tilt ?? 0;
        tiltPivot = mod.params.pivot ?? 1000;
      } else if (mod.type === 'De-Harshness Dynamic') {
        deHarshCenter = mod.params.center ?? 3600;
        deHarshGain -= clamp(mod.params.amount ?? 3.5, 0, 12);
      } else if (mod.type === 'Tube Simulator') {
        drive = Math.max(drive, (mod.params.drive ?? 20) * ((mod.params.mix ?? 60) / 100));
      } else if (mod.type === 'Tape Saturation') {
        drive = Math.max(drive, (mod.params.saturation ?? 25) * 0.7);
        lpfFreq = Math.min(lpfFreq, mod.params.hfRoll ?? nyquist);
      } else if (mod.type === 'Harmonic Exciter') {
        drive = Math.max(drive, (mod.params.harmonics ?? 26) * ((mod.params.mix ?? 30) / 100) * 0.6);
      } else if (mod.type === 'Multiband Comp') {
        compThresh = mod.params.threshold ?? -18;
        compRatio = mod.params.ratio ?? 3;
        compAttack = (mod.params.attack ?? 15) / 1000;
        trimDb += mod.params.makeup ?? 0;
      } else if (mod.type === 'Master Limiter') {
        limThresh = mod.params.ceiling ?? -0.3;
        trimDb += (mod.params.drive ?? 0) * 0.5;
      } else if (mod.type === 'M/S Stereo Widener') {
        sidePct = mod.params.width ?? 100;
        midDb += mod.params.center ?? 0;
      } else if (mod.type === 'Crossfeed Matrix') {
        crossfeedPct = clamp(mod.params.feed ?? 35, 0, 100);
        crossfeedCutoff = clamp(mod.params.cutoff ?? 720, 300, 2000);
        crossfeedDelayMs = clamp(mod.params.delay ?? 0.3, 0.1, 0.8);
      } else if (mod.type === 'Precision Stereo Delay') {
        delayTime = (mod.params.timeL ?? 140) / 1000;
        delayFb = clamp((mod.params.feedback ?? 20) / 100, 0, 0.85);
        delayWet = clamp((mod.params.mix ?? 15) / 100, 0, 0.6);
      } else if (mod.type === 'Studio Room Reverb' || mod.type === 'Concert Hall') {
        reverbDecay = clamp(mod.params.decay ?? 1.1, 0.2, 5.0);
        reverbDampHz = clamp(mod.params.damp ?? 8400, 1500, nyquist);
        reverbWet = Math.max(reverbWet, clamp((mod.params.mix ?? 15) / 100, 0, 0.6));
      } else if (mod.type === 'Channel Trim & Balance') {
        trimDb += mod.params.trim ?? 0;
        panVal = clamp((mod.params.balance ?? 0) / 100, -1, 1);
      }
    }

    if (this.hpfNode) this.hpfNode.frequency.setTargetAtTime(clamp(hpfFreq, 15, nyquist), now, 0.02);
    if (this.lpfNode) this.lpfNode.frequency.setTargetAtTime(clamp(lpfFreq, 500, nyquist), now, 0.02);
    if (this.tiltLowNode && this.tiltHighNode) {
      this.tiltLowNode.frequency.setTargetAtTime(clamp(tiltPivot, 200, 4000), now, 0.02);
      this.tiltHighNode.frequency.setTargetAtTime(clamp(tiltPivot, 200, 4000), now, 0.02);
      this.tiltLowNode.gain.setTargetAtTime(clamp(-tiltDb, -10, 10), now, 0.02);
      this.tiltHighNode.gain.setTargetAtTime(clamp(tiltDb, -10, 10), now, 0.02);
    }
    if (this.deHarshNode) {
      this.deHarshNode.frequency.setTargetAtTime(clamp(deHarshCenter, 1200, nyquist), now, 0.02);
      this.deHarshNode.gain.setTargetAtTime(clamp(deHarshGain, -15, 0), now, 0.02);
    }
    if (this.shaperNode) this.shaperNode.curve = this.makeTubeCurve(drive);
    if (this.compressorNode) {
      this.compressorNode.threshold.setTargetAtTime(clamp(compThresh, -60, 0), now, 0.02);
      this.compressorNode.ratio.setTargetAtTime(clamp(compRatio, 1, 20), now, 0.02);
      this.compressorNode.attack.setTargetAtTime(clamp(compAttack, 0.001, 0.5), now, 0.02);
    }
    if (this.limiterNode) {
      this.limiterNode.threshold.setTargetAtTime(clamp(limThresh, -12, 0), now, 0.02);
    }
    if (this.midGain && this.sideGain) {
      this.midGain.gain.setTargetAtTime(Math.pow(10, clamp(midDb, -6, 6) / 20), now, 0.02);
      this.sideGain.gain.setTargetAtTime(clamp(sidePct / 100, 0, 2), now, 0.02);
    }
    if (
      this.crossfeedDelayL &&
      this.crossfeedDelayR &&
      this.crossfeedFilterL &&
      this.crossfeedFilterR &&
      this.crossfeedGainL &&
      this.crossfeedGainR
    ) {
      const cfLevel = (crossfeedPct / 100) * 0.45;
      this.crossfeedDelayL.delayTime.setTargetAtTime(crossfeedDelayMs / 1000, now, 0.02);
      this.crossfeedDelayR.delayTime.setTargetAtTime(crossfeedDelayMs / 1000, now, 0.02);
      this.crossfeedFilterL.frequency.setTargetAtTime(clamp(crossfeedCutoff, 300, nyquist), now, 0.02);
      this.crossfeedFilterR.frequency.setTargetAtTime(clamp(crossfeedCutoff, 300, nyquist), now, 0.02);
      this.crossfeedGainL.gain.setTargetAtTime(cfLevel, now, 0.02);
      this.crossfeedGainR.gain.setTargetAtTime(cfLevel, now, 0.02);
    }
    if (this.delayNodeL && this.delayFeedback && this.delayMix) {
      this.delayNodeL.delayTime.setTargetAtTime(clamp(delayTime, 0.001, 0.9), now, 0.03);
      this.delayFeedback.gain.setTargetAtTime(delayFb, now, 0.03);
      this.delayMix.gain.setTargetAtTime(delayWet, now, 0.03);
    }
    if (this.reverbNode && this.reverbDamp && this.reverbMix) {
      const sig = reverbDecay.toFixed(1);
      if (reverbWet > 0 && sig !== this.lastReverbSig) {
        this.reverbNode.buffer = this.makeImpulseResponse(this.ctx, reverbDecay);
        this.lastReverbSig = sig;
      }
      this.reverbDamp.frequency.setTargetAtTime(clamp(reverbDampHz, 500, nyquist), now, 0.03);
      this.reverbMix.gain.setTargetAtTime(reverbWet, now, 0.03);
    }
    if (this.pannerNode) {
      this.pannerNode.pan.setTargetAtTime(panVal, now, 0.02);
    }
    if (this.trimGain) {
      this.trimGain.gain.setTargetAtTime(Math.pow(10, clamp(trimDb, -12, 12) / 20), now, 0.02);
    }
  }

  public stopSource(): void {
    if (this.chordTimer !== null) {
      window.clearInterval(this.chordTimer);
      this.chordTimer = null;
    }
    for (const osc of this.chordOscs) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // ignore stopped osc
      }
    }
    this.chordOscs = [];

    if (this.sourceNode) {
      try {
        if ('stop' in this.sourceNode && typeof (this.sourceNode as AudioBufferSourceNode).stop === 'function') {
          (this.sourceNode as AudioBufferSourceNode).stop();
        }
        this.sourceNode.disconnect();
      } catch {
        // ignore
      }
      this.sourceNode = null;
    }

    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      this.mediaStream = null;
    }

    if (this.mediaAudioEl) {
      this.mediaAudioEl.pause();
    }
    this.currentSource = 'off';
    this.currentFileName = null;
  }

  public startPinkNoise(): void {
    const ctx = this.ensureContext();
    this.stopSource();
    if (!this.masterSplitGain) return;

    const length = ctx.sampleRate * 4;
    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.065;
        b6 = white * 0.115926;
      }
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.connect(this.masterSplitGain);
    src.start();
    this.sourceNode = src;
    this.currentSource = 'pink_noise';
  }

  public startWarmChord(): void {
    const ctx = this.ensureContext();
    this.stopSource();
    if (!this.masterSplitGain) return;

    const chordGain = ctx.createGain();
    chordGain.gain.value = 0.14;
    chordGain.connect(this.masterSplitGain);

    const freqs = [110, 164.81, 220, 277.18, 329.63, 440, 659.25];
    this.chordOscs = freqs.map((f, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx % 2 === 0 ? 'sawtooth' : 'triangle';
      osc.frequency.value = f;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 2600;
      const g = ctx.createGain();
      g.gain.value = 0.18 / Math.sqrt(idx + 1);
      osc.connect(filter);
      filter.connect(g);
      g.connect(chordGain);
      osc.start();
      return osc;
    });

    let step = 0;
    const progressions = [
      [110, 164.81, 220, 277.18, 329.63, 440, 659.25],
      [98, 146.83, 196, 246.94, 293.66, 392, 587.33],
      [130.81, 196, 261.63, 329.63, 392, 523.25, 783.99],
      [123.47, 185, 246.94, 311.13, 369.99, 493.88, 739.99],
    ];
    this.chordTimer = window.setInterval(() => {
      if (!this.ctx) return;
      step = (step + 1) % progressions.length;
      const next = progressions[step];
      this.chordOscs.forEach((osc, i) => {
        osc.frequency.setTargetAtTime(next[i], this.ctx!.currentTime, 0.08);
      });
    }, 1800);

    this.sourceNode = chordGain;
    this.currentSource = 'warm_chord';
  }

  public loadAudioFile(file: File): void {
    const ctx = this.ensureContext();
    this.stopSource();
    if (!this.masterSplitGain) return;

    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
    }
    this.objectUrl = URL.createObjectURL(file);
    this.currentFileName = file.name;

    if (!this.mediaAudioEl) {
      this.mediaAudioEl = new Audio();
      this.mediaAudioEl.loop = true;
      this.mediaAudioEl.crossOrigin = 'anonymous';
      this.mediaSourceNode = ctx.createMediaElementSource(this.mediaAudioEl);
    }
    this.mediaAudioEl.src = this.objectUrl;
    if (this.mediaSourceNode) {
      this.mediaSourceNode.connect(this.masterSplitGain);
    }
    void this.mediaAudioEl.play();
    this.currentSource = 'custom_file';
  }

  private isVirtualCableName(label: string): boolean {
    return /cable|vb-audio|voicemeeter|virtual|loopback|vaio|hi-fi|vac|ケーブル|ステレオ\s*ミキサー|stereo\s*mix/i.test(
      label
    );
  }

  private normalizeEndpointNameForPair(label: string): string {
    return label
      .toLowerCase()
      .replace(/^(default|communications|既定|通信)\s*[-–:]\s*/i, '')
      .replace(/\b(input|output|in|out|playback|recording|mic|speaker|speakers)\b/gi, ' ')
      .replace(/(インプット|アウトプット|入力|出力|再生|録音|スピーカー|マイク)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private extractDriverSuffix(label: string): string {
    const match = label.match(/\(([^()]+)\)\s*$/);
    return match ? match[1].toLowerCase().trim() : '';
  }

  private findPairedCableEndpoint(
    source: { deviceId: string; groupId?: string; label?: string },
    allDevices: MediaDeviceInfo[],
    targetKind: 'audioinput' | 'audiooutput'
  ): MediaDeviceInfo | null {
    const concrete = allDevices.filter(
      (d) => d.kind === targetKind && d.deviceId !== 'default' && d.deviceId !== 'communications'
    );
    const pool = concrete.length > 0 ? concrete : allDevices.filter((d) => d.kind === targetKind);
    if (pool.length === 0) return null;

    const srcLabel = source.label ?? '';
    const srcNorm = this.normalizeEndpointNameForPair(srcLabel);
    const srcSuffix = this.extractDriverSuffix(srcLabel);
    const srcIsCable = this.isVirtualCableName(srcLabel);

    if (srcNorm.length > 0) {
      const exactPair = pool.find((d) => {
        if (!d.label) return false;
        const candNorm = this.normalizeEndpointNameForPair(d.label);
        return candNorm === srcNorm && (srcIsCable || this.isVirtualCableName(d.label));
      });
      if (exactPair) return exactPair;
    }

    if (source.groupId && source.groupId !== 'default') {
      const groupPair = pool.find((d) => {
        if (d.groupId !== source.groupId) return false;
        const candSuffix = this.extractDriverSuffix(d.label);
        const suffixMatches = Boolean(srcSuffix && candSuffix && srcSuffix === candSuffix);
        return (srcIsCable || this.isVirtualCableName(d.label)) && (suffixMatches || !srcSuffix);
      });
      if (groupPair) return groupPair;
    }

    if (srcSuffix && srcIsCable) {
      const suffixPair = pool.find((d) => this.extractDriverSuffix(d.label) === srcSuffix);
      if (suffixPair) return suffixPair;
    }

    return null;
  }

  public async startVirtualCableInput(
    deviceId: string,
    deviceLabel?: string,
    deviceKind: 'audioinput' | 'audiooutput' = 'audioinput'
  ): Promise<{ ok: boolean; label?: string; error?: string }> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices) {
      return {
        ok: false,
        error: 'このブラウザはオーディオ入力キャプチャに対応していません',
      };
    }

    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    if (this.outputDeviceId) {
      await this.applySinkId(ctx, this.outputDeviceId);
    }
    this.stopSource();
    if (!this.masterSplitGain) {
      return { ok: false, error: 'DSPオーディオグラフが初期化されていません' };
    }

    let resolvedInputId = deviceId;
    let displayPrefix = '';

    if (deviceKind === 'audiooutput' && navigator.mediaDevices.enumerateDevices) {
      try {
        const allDevices = await navigator.mediaDevices.enumerateDevices();
        const srcEntry =
          allDevices.find((d) => d.kind === 'audiooutput' && d.deviceId === deviceId) ?? {
            deviceId,
            groupId: '',
            label: deviceLabel ?? '',
          };
        const paired = this.findPairedCableEndpoint(
          {
            deviceId: srcEntry.deviceId,
            groupId: srcEntry.groupId,
            label: srcEntry.label || deviceLabel,
          },
          allDevices,
          'audioinput'
        );

        if (paired) {
          resolvedInputId = paired.deviceId;
          displayPrefix = `${deviceLabel || srcEntry.label} (← ${paired.label})`;
        } else if (typeof navigator.mediaDevices.getDisplayMedia === 'function') {
          const displayStream = await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: {
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
            },
          });
          for (const vt of displayStream.getVideoTracks()) {
            vt.stop();
            displayStream.removeTrack(vt);
          }
          if (displayStream.getAudioTracks().length === 0) {
            return {
              ok: false,
              error:
                '選択した再生デバイスに音声トラックがありませんでした（共有時に「システムオーディオを共有」を有効にしてください）',
            };
          }
          const src = ctx.createMediaStreamSource(displayStream);
          src.connect(this.masterSplitGain);
          this.mediaStream = displayStream;
          this.sourceNode = src;
          const activeLabel = `${deviceLabel || 'システムループバック'} (ループバック)`;
          this.currentFileName = activeLabel;
          this.currentSource = 'virtual_cable';
          return { ok: true, label: activeLabel };
        } else {
          return {
            ok: false,
            error:
              '選択された再生デバイスに対応するWindows仮想ケーブル入力 (CABLE Output 等) が見つかりませんでした',
          };
        }
      } catch (err) {
        return {
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : '再生デバイスからのループバック取得に失敗しました',
        };
      }
    }

    if (!navigator.mediaDevices.getUserMedia) {
      return {
        ok: false,
        error: 'このブラウザはオーディオ入力キャプチャ (getUserMedia) に対応していません',
      };
    }

    const buildConstraints = (exact: boolean): MediaTrackConstraints => {
      const c: MediaTrackConstraints = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      };
      if (resolvedInputId && resolvedInputId !== 'default') {
        c.deviceId = exact ? { exact: resolvedInputId } : { ideal: resolvedInputId };
      }
      return c;
    };

    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: buildConstraints(true) });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'OverconstrainedError') {
          stream = await navigator.mediaDevices.getUserMedia({ audio: buildConstraints(false) });
        } else {
          throw err;
        }
      }

      const track = stream.getAudioTracks()[0];
      const activeLabel = displayPrefix || track?.label || deviceLabel || '入力デバイス';

      const src = ctx.createMediaStreamSource(stream);
      src.connect(this.masterSplitGain);
      this.mediaStream = stream;
      this.sourceNode = src;
      this.currentFileName = activeLabel;
      this.currentSource = 'virtual_cable';
      return { ok: true, label: activeLabel };
    } catch (err) {
      return {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : '入力デバイスへのアクセスが拒否されました',
      };
    }
  }

  public async setOutputDevice(
    deviceId: string,
    deviceKind: 'audioinput' | 'audiooutput' = 'audiooutput',
    deviceLabel?: string
  ): Promise<{ ok: boolean; resolvedLabel?: string; effectiveDeviceId?: string; error?: string }> {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    let targetSinkId = deviceId;
    let resolvedLabel = deviceLabel;

    if (deviceKind === 'audioinput' && typeof navigator !== 'undefined' && navigator.mediaDevices?.enumerateDevices) {
      try {
        const allDevices = await navigator.mediaDevices.enumerateDevices();
        const srcEntry =
          allDevices.find((d) => d.kind === 'audioinput' && d.deviceId === deviceId) ?? {
            deviceId,
            groupId: '',
            label: deviceLabel ?? '',
          };
        const paired = this.findPairedCableEndpoint(
          {
            deviceId: srcEntry.deviceId,
            groupId: srcEntry.groupId,
            label: srcEntry.label || deviceLabel,
          },
          allDevices,
          'audiooutput'
        );
        if (!paired) {
          return {
            ok: false,
            error:
              '選択された録音デバイスに対応するWindows再生出力 (CABLE Input 等) が見つかりませんでした',
          };
        }
        targetSinkId = paired.deviceId;
        resolvedLabel = `${deviceLabel || srcEntry.label} (→ ${paired.label})`;
      } catch (err) {
        return {
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : 'Windows出力デバイスの解決に失敗しました',
        };
      }
    }

    this.outputDeviceId = targetSinkId;
    const res = await this.applySinkId(ctx, targetSinkId);
    return {
      ok: res.ok,
      resolvedLabel,
      effectiveDeviceId: targetSinkId,
      error: res.error,
    };
  }

  public isSinkSelectionSupported(): boolean {
    if (typeof window === 'undefined') return false;
    const ctxSupported =
      typeof window.AudioContext !== 'undefined' &&
      typeof (window.AudioContext.prototype as unknown as AudioContextWithSinkId).setSinkId ===
        'function';
    return ctxSupported || this.canUseElementSink();
  }

  public getOutputDeviceId(): string {
    return this.outputDeviceId;
  }

  public restartEngine(): void {
    const prevSource = this.currentSource;
    this.stopSource();
    if (this.sinkAudioEl) {
      this.sinkAudioEl.pause();
      this.sinkAudioEl.srcObject = null;
      this.sinkAudioEl = null;
    }
    this.sinkStreamDest = null;
    this.usingElementSink = false;

    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
      this.mediaAudioEl = null;
      this.mediaSourceNode = null;
    }
    if (prevSource === 'pink_noise') {
      this.startPinkNoise();
    } else if (prevSource === 'warm_chord') {
      this.startWarmChord();
    }
  }

  public getSource(): { type: MonitorSourceType; fileName: string | null } {
    return { type: this.currentSource, fileName: this.currentFileName };
  }

  public getGainReductionDb(): number {
    if (!this.compressorNode || !this.limiterNode) return 0;
    const compGr = Math.abs(this.compressorNode.reduction || 0);
    const limGr = Math.abs(this.limiterNode.reduction || 0);
    return Math.min(24, compGr + limGr);
  }

  public getIoLevelsDb(): { inputDb: number; outputDb: number } {
    if (this.currentSource === 'off' || !this.inputAnalyser || !this.analyser) {
      return { inputDb: -60, outputDb: -60 };
    }
    const calcDb = (node: AnalyserNode): number => {
      node.getFloatTimeDomainData(this.levelScratch);
      let sum = 0;
      for (let i = 0; i < this.levelScratch.length; i++) {
        const s = this.levelScratch[i];
        sum += s * s;
      }
      const rms = Math.sqrt(sum / this.levelScratch.length);
      if (rms <= 0.0001) return -60;
      return clamp(20 * Math.log10(rms), -60, 0);
    };
    return {
      inputDb: calcDb(this.inputAnalyser),
      outputDb: calcDb(this.analyser),
    };
  }

  public getSpectrumData(outArray: Uint8Array<ArrayBuffer>): boolean {
    if (!this.analyser || this.currentSource === 'off') return false;
    this.analyser.getByteFrequencyData(outArray);
    return true;
  }

  public getSampleRate(): number {
    return this.ctx?.sampleRate ?? this.probedSampleRate ?? 48000;
  }

  public probeEnvironmentSampleRate(): number {
    if (this.ctx) {
      this.probedSampleRate = this.ctx.sampleRate;
      return this.ctx.sampleRate;
    }
    if (this.probedSampleRate !== null) {
      return this.probedSampleRate;
    }
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const tempCtx = new AudioCtx();
        this.probedSampleRate = tempCtx.sampleRate;
        void tempCtx.close().catch(() => {});
        return this.probedSampleRate;
      }
    } catch {
      // ignore
    }
    return 48000;
  }
}

export const dspEngine = new WebAudioDspEngine();
