import type { ChannelMode, EqBand, FxModuleState } from '../types/dsp';
import { clamp } from './biquadMath';

export type MonitorSourceType =
  | 'off'
  | 'pink_noise'
  | 'warm_chord'
  | 'custom_file'
  | 'virtual_cable';

export interface DspParamsSnapshot {
  dspEnabled: boolean;
  preGainDb: number;
  chMode: ChannelMode;
  bandsL: EqBand[];
  bandsR: EqBand[];
  modules: FxModuleState[];
}

export type DiagnosticLogLevel = 'info' | 'warn' | 'error';

export interface DspDiagnosticLogEntry {
  id: number;
  time: string;
  stage: 'INPUT' | 'DSP' | 'OUTPUT' | 'VERIFY';
  level: DiagnosticLogLevel;
  message: string;
}

export interface AppliedInputConstraints {
  deviceId: string | null;
  channelCount: number | null;
  sampleRate: number | null;
  echoCancellation: boolean | null;
  noiseSuppression: boolean | null;
  autoGainControl: boolean | null;
  voiceIsolation: boolean | null;
}

export interface BypassDiagnosticSnapshot {
  active: boolean;
  dspEnabled: boolean;
  probeMode: 'worklet' | 'analyser_fallback';
  inputDeviceId: string;
  inputDeviceKind: 'audioinput' | 'audiooutput';
  outputDeviceId: string;
  outputDeviceKind: 'audioinput' | 'audiooutput';
  appliedSinkId: string;
  inputSampleRate: number | null;
  dspSampleRate: number;
  inputChannelCount: number | null;
  outputChannelCount: number;
  inputPeakDb: number;
  inputRmsDb: number;
  outputPeakDb: number;
  outputRmsDb: number;
  correlation: number | null;
  lagSamples: number;
  underrunCount: number;
  overflowCount: number;
  appliedConstraints: AppliedInputConstraints;
}

export interface PipelineDiagnostics {
  input: {
    active: boolean;
    sourceType: MonitorSourceType;
    label: string | null;
    trackState: MediaStreamTrackState | 'none';
    trackMuted: boolean;
    trackEnabled: boolean;
    isStereoMix: boolean;
    resolvedDeviceId: string | null;
    channelCount: number | null;
    sampleRate: number | null;
    appliedConstraints: AppliedInputConstraints;
  };
  dsp: {
    contextState: AudioContextState | 'uninitialized';
    sampleRate: number;
    dspEnabled: boolean;
    graphConnected: boolean;
    preGainDb: number;
    activeEqBandCount: number;
    enabledFxCount: number;
    enabledFxTypes: string[];
    inputDb: number;
    outputDb: number;
  };
  output: {
    configuredDeviceId: string;
    configuredKind: 'audioinput' | 'audiooutput';
    effectiveSinkId: string;
    appliedSinkId: string;
    sinkRouteMode: 'direct_context' | 'element_fallback' | 'default';
    sinkSupported: boolean;
    lastError: string | null;
  };
}

interface AudioContextWithSinkId extends AudioContext {
  sinkId?: string;
  setSinkId?: (sinkId: string) => Promise<void>;
}

type HTMLAudioElementWithSinkId = HTMLAudioElement & {
  sinkId?: string;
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
  private outputDeviceKind: 'audioinput' | 'audiooutput' = 'audiooutput';
  private effectiveSinkId: string = '';
  private lastOutputError: string | null = null;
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
  private tapeBumpNode: BiquadFilterNode | null = null;
  private exciterShelfNode: BiquadFilterNode | null = null;
  private deHarshNode: BiquadFilterNode | null = null;
  private shaperNode: WaveShaperNode | null = null;
  private quantizerNode: WaveShaperNode | null = null;
  private compressorNode: DynamicsCompressorNode | null = null;
  private transientCompNode: DynamicsCompressorNode | null = null;
  private transientMakeupGain: GainNode | null = null;
  private limiterNode: DynamicsCompressorNode | null = null;
  private dynamicsBypassGain: GainNode | null = null;
  private dynamicsWetGain: GainNode | null = null;
  private dynamicsActive: boolean = false;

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

  // Chorus / Vinyl flutter parallel send
  private chorusSplitter: ChannelSplitterNode | null = null;
  private chorusMerger: ChannelMergerNode | null = null;
  private chorusDelayL: DelayNode | null = null;
  private chorusDelayR: DelayNode | null = null;
  private chorusLfo: OscillatorNode | null = null;
  private chorusLfoDepthL: GainNode | null = null;
  private chorusLfoDepthR: GainNode | null = null;
  private chorusMix: GainNode | null = null;

  // True Stereo Delay & Reverb parallel sends
  private delaySplitter: ChannelSplitterNode | null = null;
  private delayMerger: ChannelMergerNode | null = null;
  private delayNodeL: DelayNode | null = null;
  private delayNodeR: DelayNode | null = null;
  private delayFeedbackL: GainNode | null = null;
  private delayFeedbackR: GainNode | null = null;
  private delayMix: GainNode | null = null;

  private reverbPreDelay: DelayNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbDamp: BiquadFilterNode | null = null;
  private reverbMix: GainNode | null = null;

  private pannerNode: StereoPannerNode | null = null;
  private trimGain: GainNode | null = null;
  private inputAnalyser: AnalyserNode | null = null;
  private analyser: AnalyserNode | null = null;
  private outputSinkGain: GainNode | null = null;
  private levelScratch: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(2048 * 4));
  private outTimeScratch: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(2048 * 4));

  private bypassProbeNode: AudioWorkletNode | null = null;
  private bypassProbeZeroGain: GainNode | null = null;
  private bypassProbeActive: boolean = false;
  private bypassMetrics = {
    inputPeak: 0,
    inputRms: 0,
    outputPeak: 0,
    outputRms: 0,
    correlation: null as number | null,
    lagSamples: 0,
    underrunCount: 0,
    overflowCount: 0,
  };
  private appliedInputConstraints: AppliedInputConstraints = {
    deviceId: null,
    channelCount: null,
    sampleRate: null,
    echoCancellation: null,
    noiseSuppression: null,
    autoGainControl: null,
    voiceIsolation: null,
  };

  private currentSource: MonitorSourceType = 'off';
  private currentFileName: string | null = null;
  private lastInputConfig: {
    deviceId: string;
    deviceLabel?: string;
    deviceKind: 'audioinput' | 'audiooutput';
  } | null = null;
  private chordTimer: number | null = null;
  private chordOscs: OscillatorNode[] = [];
  private probedSampleRate: number | null = null;
  private lastReverbSig: string = '';
  private lastQuantSig: string = 'off';
  private lastShaperSig: string = 'off';
  private lastDspParams: DspParamsSnapshot | null = null;

  private logSeq: number = 1;
  private logs: DspDiagnosticLogEntry[] = [];
  private logListeners: Set<() => void> = new Set();

  private pushLog(
    stage: DspDiagnosticLogEntry['stage'],
    level: DiagnosticLogLevel,
    message: string
  ): void {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    const entry: DspDiagnosticLogEntry = {
      id: this.logSeq++,
      time,
      stage,
      level,
      message,
    };
    this.logs = [entry, ...this.logs].slice(0, 40);
    if (level === 'error') {
      console.error(`[AcousticDSP][${stage}] ${message}`);
    } else if (level === 'warn') {
      console.warn(`[AcousticDSP][${stage}] ${message}`);
    }
    this.logListeners.forEach((cb) => {
      try {
        cb();
      } catch {
        // ignore listener errors
      }
    });
  }

  public getLogs(): DspDiagnosticLogEntry[] {
    return this.logs;
  }

  public clearLogs(): void {
    this.logs = [];
    this.logListeners.forEach((cb) => cb());
  }

  public subscribeLogs(listener: () => void): () => void {
    this.logListeners.add(listener);
    return () => {
      this.logListeners.delete(listener);
    };
  }

  private createAudioContextInstance(preferredSampleRate?: number): AudioContext {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (preferredSampleRate && preferredSampleRate > 0) {
      try {
        return new AudioCtx({ sampleRate: preferredSampleRate, latencyHint: 'playback' });
      } catch {
        // Browser rejected explicit sampleRate; fall back to system rate
      }
    }
    try {
      return new AudioCtx({ latencyHint: 'playback' });
    } catch {
      return new AudioCtx();
    }
  }

  private ensureContext(preferredSampleRate?: number): AudioContext {
    if (!this.ctx) {
      this.ctx = this.createAudioContextInstance(preferredSampleRate);
      this.buildGraph(this.ctx);
      this.pushLog('DSP', 'info', `AudioContext生成 (${this.ctx.sampleRate}Hz, state=${this.ctx.state})`);
      if (this.lastDspParams) {
        this.applyParamsToNodes(this.ctx, this.lastDspParams, true);
      }
      if (this.effectiveSinkId || this.outputDeviceId) {
        void this.applySinkId(this.ctx, this.effectiveSinkId || this.outputDeviceId);
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private async resumeContextWithTimeout(ctx: AudioContext, timeoutMs = 450): Promise<void> {
    if (ctx.state === 'running') return;
    try {
      await Promise.race([
        ctx.resume(),
        new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
      ]);
    } catch {
      // Autoplay restriction or transient resume error
    }
  }

  private async applySinkId(ctx: AudioContext, deviceId: string): Promise<{ ok: boolean; error?: string }> {
    const sinkTarget = !deviceId || deviceId === 'default' ? '' : deviceId;
    const sinkCtx = ctx as AudioContextWithSinkId;

    if (typeof sinkCtx.setSinkId === 'function') {
      try {
        if (this.usingElementSink && this.analyser) {
          this.switchOutputToDirectDestination(ctx);
        }
        await sinkCtx.setSinkId(sinkTarget);
        this.lastOutputError = null;
        this.pushLog(
          'OUTPUT',
          'info',
          `AudioContext.setSinkId 適用成功: ${sinkTarget || 'default'}`
        );
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.pushLog(
          'OUTPUT',
          'warn',
          `AudioContext.setSinkId 失敗 (${msg}) — Elementフォールバック試行`
        );
        if (!this.canUseElementSink()) {
          this.lastOutputError = msg;
          this.pushLog('OUTPUT', 'error', `出力デバイス切替失敗: ${msg}`);
          return {
            ok: false,
            error: msg || '出力デバイスの切替に失敗しました',
          };
        }
      }
    }

    if (this.canUseElementSink() && this.analyser) {
      try {
        this.switchOutputToElementSink(ctx);
        if (this.sinkAudioEl?.setSinkId) {
          await this.sinkAudioEl.setSinkId(sinkTarget);
          await this.sinkAudioEl.play().catch((playErr) => {
            this.pushLog(
              'OUTPUT',
              'warn',
              `HTMLAudioElement.play 保留: ${playErr instanceof Error ? playErr.message : String(playErr)}`
            );
          });
          this.lastOutputError = null;
          this.pushLog(
            'OUTPUT',
            'info',
            `HTMLAudioElement.setSinkId 適用成功: ${sinkTarget || 'default'}`
          );
          return { ok: true };
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '出力デバイスの切替に失敗しました';
        this.lastOutputError = msg;
        this.pushLog('OUTPUT', 'error', `Element.setSinkId 失敗: ${msg}`);
        return {
          ok: false,
          error: msg,
        };
      }
    }

    const unsupportedMsg = 'このブラウザ環境は出力デバイス切替 (setSinkId) に対応していません';
    this.lastOutputError = unsupportedMsg;
    this.pushLog('OUTPUT', 'error', unsupportedMsg);
    return {
      ok: false,
      error: unsupportedMsg,
    };
  }

  private canUseElementSink(): boolean {
    if (typeof HTMLAudioElement === 'undefined') return false;
    return typeof (HTMLAudioElement.prototype as HTMLAudioElementWithSinkId).setSinkId === 'function';
  }

  private switchOutputToDirectDestination(ctx: AudioContext): void {
    if (!this.outputSinkGain) return;
    try {
      this.outputSinkGain.disconnect();
    } catch {
      // ignore
    }
    this.outputSinkGain.connect(ctx.destination);
    if (this.sinkAudioEl) {
      this.sinkAudioEl.pause();
      this.sinkAudioEl.srcObject = null;
    }
    this.usingElementSink = false;
  }

  private switchOutputToElementSink(ctx: AudioContext): void {
    if (!this.outputSinkGain) return;
    if (!this.sinkStreamDest) {
      this.sinkStreamDest = ctx.createMediaStreamDestination();
    }
    if (!this.sinkAudioEl) {
      this.sinkAudioEl = new Audio() as HTMLAudioElementWithSinkId;
      this.sinkAudioEl.autoplay = true;
    }
    try {
      this.outputSinkGain.disconnect();
    } catch {
      // ignore
    }
    this.outputSinkGain.connect(this.sinkStreamDest);
    this.sinkAudioEl.srcObject = this.sinkStreamDest.stream;
    this.usingElementSink = true;
  }

  private makeTubeCurve(driveAmount: number, biasPct = 0): Float32Array<ArrayBuffer> {
    const samples = 1024;
    const buffer = new ArrayBuffer(samples * 4);
    const curve = new Float32Array(buffer);
    const k = 1 + (driveAmount / 100) * 18;
    const biasOffset = clamp(biasPct / 100, -0.5, 0.5) * 0.25;
    const normAtOne = ((3 + k) * 20 * (Math.PI / 180)) / (Math.PI + k);
    const gainNorm = normAtOne > 0.01 ? 1 / normAtOne : 1;
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / samples - 1;
      const biased = clamp(x + biasOffset * (1 - x * x), -1, 1);
      const shaped =
        ((3 + k) * biased * 20 * (Math.PI / 180)) / (Math.PI + k * Math.abs(biased));
      curve[i] = clamp(shaped * gainNorm, -1, 1);
    }
    return curve;
  }

  private makeQuantizerCurve(bits: number, mixPct: number): Float32Array<ArrayBuffer> {
    const samples = 2048;
    const buffer = new ArrayBuffer(samples * 4);
    const curve = new Float32Array(buffer);
    const levels = Math.pow(2, clamp(bits, 4, 24) - 1);
    const wet = clamp(mixPct / 100, 0, 1);
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / samples - 1;
      const quantized = Math.round(x * levels) / levels;
      curve[i] = clamp(x * (1 - wet) + quantized * wet, -1, 1);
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
    this.dryBypassGain.channelCount = 2;
    this.dryBypassGain.channelCountMode = 'explicit';

    this.wetPreGain = ctx.createGain();
    this.wetPreGain.gain.value = 1;
    this.wetPreGain.channelCount = 2;
    this.wetPreGain.channelCountMode = 'explicit';

    this.wetOutGain = ctx.createGain();
    this.wetOutGain.gain.value = 1;
    this.wetOutGain.channelCount = 2;
    this.wetOutGain.channelCountMode = 'explicit';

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

    // Initialize HPF/LPF as 0dB peaking (exact H(z)=1 unity pass-through) until an FX module enables them
    this.hpfNode = ctx.createBiquadFilter();
    this.hpfNode.type = 'peaking';
    this.hpfNode.frequency.value = 24;
    this.hpfNode.Q.value = 0.707;
    this.hpfNode.gain.value = 0;

    this.lpfNode = ctx.createBiquadFilter();
    this.lpfNode.type = 'peaking';
    this.lpfNode.frequency.value = 20000;
    this.lpfNode.Q.value = 0.707;
    this.lpfNode.gain.value = 0;

    this.tiltLowNode = ctx.createBiquadFilter();
    this.tiltLowNode.type = 'lowshelf';
    this.tiltLowNode.frequency.value = 1000;
    this.tiltLowNode.gain.value = 0;

    this.tiltHighNode = ctx.createBiquadFilter();
    this.tiltHighNode.type = 'highshelf';
    this.tiltHighNode.frequency.value = 1000;
    this.tiltHighNode.gain.value = 0;

    this.tapeBumpNode = ctx.createBiquadFilter();
    this.tapeBumpNode.type = 'lowshelf';
    this.tapeBumpNode.frequency.value = 85;
    this.tapeBumpNode.gain.value = 0;

    this.exciterShelfNode = ctx.createBiquadFilter();
    this.exciterShelfNode.type = 'highshelf';
    this.exciterShelfNode.frequency.value = 4800;
    this.exciterShelfNode.gain.value = 0;

    this.deHarshNode = ctx.createBiquadFilter();
    this.deHarshNode.type = 'peaking';
    this.deHarshNode.frequency.value = 3600;
    this.deHarshNode.Q.value = 2.0;
    this.deHarshNode.gain.value = 0;

    this.shaperNode = ctx.createWaveShaper();
    this.shaperNode.oversample = '2x';
    this.shaperNode.curve = null;
    this.lastShaperSig = 'off';

    this.quantizerNode = ctx.createWaveShaper();
    this.quantizerNode.oversample = 'none';
    this.quantizerNode.curve = null;
    this.lastQuantSig = 'off';

    this.compressorNode = ctx.createDynamicsCompressor();
    this.compressorNode.threshold.value = 0;
    this.compressorNode.knee.value = 6;
    this.compressorNode.ratio.value = 1;

    this.transientCompNode = ctx.createDynamicsCompressor();
    this.transientCompNode.threshold.value = 0;
    this.transientCompNode.knee.value = 6;
    this.transientCompNode.ratio.value = 1;
    this.transientCompNode.attack.value = 0.025;
    this.transientCompNode.release.value = 0.12;

    this.transientMakeupGain = ctx.createGain();
    this.transientMakeupGain.gain.value = 1;

    this.limiterNode = ctx.createDynamicsCompressor();
    this.limiterNode.threshold.value = 0;
    this.limiterNode.knee.value = 0;
    this.limiterNode.ratio.value = 1;
    this.limiterNode.attack.value = 0.002;
    this.limiterNode.release.value = 0.08;

    this.dynamicsBypassGain = ctx.createGain();
    this.dynamicsBypassGain.gain.value = 1;
    this.dynamicsBypassGain.channelCount = 2;
    this.dynamicsBypassGain.channelCountMode = 'explicit';

    this.dynamicsWetGain = ctx.createGain();
    this.dynamicsWetGain.gain.value = 0;
    this.dynamicsWetGain.channelCount = 2;
    this.dynamicsWetGain.channelCountMode = 'explicit';
    this.dynamicsActive = false;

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

    // Chorus / Flutter parallel stage
    this.chorusSplitter = ctx.createChannelSplitter(2);
    this.chorusMerger = ctx.createChannelMerger(2);
    this.chorusDelayL = ctx.createDelay(0.08);
    this.chorusDelayL.delayTime.value = 0.014;
    this.chorusDelayR = ctx.createDelay(0.08);
    this.chorusDelayR.delayTime.value = 0.017;
    this.chorusLfo = ctx.createOscillator();
    this.chorusLfo.type = 'sine';
    this.chorusLfo.frequency.value = 0.8;
    this.chorusLfoDepthL = ctx.createGain();
    this.chorusLfoDepthL.gain.value = 0;
    this.chorusLfoDepthR = ctx.createGain();
    this.chorusLfoDepthR.gain.value = 0;
    this.chorusMix = ctx.createGain();
    this.chorusMix.gain.value = 0;
    this.chorusLfo.start();

    // True Stereo Delay send
    this.delaySplitter = ctx.createChannelSplitter(2);
    this.delayMerger = ctx.createChannelMerger(2);
    this.delayNodeL = ctx.createDelay(1.0);
    this.delayNodeL.delayTime.value = 0.14;
    this.delayNodeR = ctx.createDelay(1.0);
    this.delayNodeR.delayTime.value = 0.21;
    this.delayFeedbackL = ctx.createGain();
    this.delayFeedbackL.gain.value = 0;
    this.delayFeedbackR = ctx.createGain();
    this.delayFeedbackR.gain.value = 0;
    this.delayMix = ctx.createGain();
    this.delayMix.gain.value = 0;

    // Reverb send
    this.reverbPreDelay = ctx.createDelay(0.2);
    this.reverbPreDelay.delayTime.value = 0;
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
    this.inputAnalyser.fftSize = 2048;

    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.78;

    this.outputSinkGain = ctx.createGain();
    this.outputSinkGain.gain.value = 1;
    this.outputSinkGain.channelCount = 2;
    this.outputSinkGain.channelCountMode = 'explicit';

    try {
      if (ctx.destination.maxChannelCount >= 2) {
        ctx.destination.channelCount = 2;
      }
    } catch {
      // ignore destination channel configuration restriction
    }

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
    this.tiltHighNode.connect(this.tapeBumpNode);
    this.tapeBumpNode.connect(this.exciterShelfNode);
    this.exciterShelfNode.connect(this.deHarshNode);
    this.deHarshNode.connect(this.shaperNode);
    this.shaperNode.connect(this.quantizerNode);

    // Parallel bypass around DynamicsCompressorNodes so unused Comp/Transient/Limiter adds 0 lookahead & 0 soft-knee distortion
    this.quantizerNode.connect(this.dynamicsBypassGain);
    this.dynamicsBypassGain.connect(this.msSplitter);

    this.quantizerNode.connect(this.dynamicsWetGain);
    this.dynamicsWetGain.connect(this.compressorNode);
    this.compressorNode.connect(this.transientCompNode);
    this.transientCompNode.connect(this.transientMakeupGain);
    this.transientMakeupGain.connect(this.limiterNode);
    this.limiterNode.connect(this.msSplitter);

    // M/S Width & Crossfeed matrix between dynamics stage and spatial bus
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

    // Spatial bus -> Direct + Chorus + Stereo Delay + Reverb -> Panner -> Trim
    this.msMerger.connect(this.pannerNode);

    // Chorus parallel send
    this.msMerger.connect(this.chorusSplitter);
    this.chorusSplitter.connect(this.chorusDelayL, 0);
    this.chorusSplitter.connect(this.chorusDelayR, 1);
    this.chorusLfo.connect(this.chorusLfoDepthL);
    this.chorusLfo.connect(this.chorusLfoDepthR);
    this.chorusLfoDepthL.connect(this.chorusDelayL.delayTime);
    this.chorusLfoDepthR.connect(this.chorusDelayR.delayTime);
    this.chorusDelayL.connect(this.chorusMerger, 0, 0);
    this.chorusDelayR.connect(this.chorusMerger, 0, 1);
    this.chorusMerger.connect(this.chorusMix);
    this.chorusMix.connect(this.pannerNode);

    // Stereo Delay parallel send (L & R independent)
    this.msMerger.connect(this.delaySplitter);
    this.delaySplitter.connect(this.delayNodeL, 0);
    this.delayNodeL.connect(this.delayFeedbackL);
    this.delayFeedbackL.connect(this.delayNodeL);
    this.delayNodeL.connect(this.delayMerger, 0, 0);

    this.delaySplitter.connect(this.delayNodeR, 1);
    this.delayNodeR.connect(this.delayFeedbackR);
    this.delayFeedbackR.connect(this.delayNodeR);
    this.delayNodeR.connect(this.delayMerger, 0, 1);

    this.delayMerger.connect(this.delayMix);
    this.delayMix.connect(this.pannerNode);

    // Reverb parallel send
    this.msMerger.connect(this.reverbPreDelay);
    this.reverbPreDelay.connect(this.reverbNode);
    this.reverbNode.connect(this.reverbDamp);
    this.reverbDamp.connect(this.reverbMix);
    this.reverbMix.connect(this.pannerNode);

    this.pannerNode.connect(this.trimGain);
    this.trimGain.connect(this.wetOutGain);
    this.wetOutGain.connect(this.analyser);
    this.analyser.connect(this.outputSinkGain!);
    this.outputSinkGain!.connect(ctx.destination);

    void this.attachBypassWorkletProbe(ctx);
  }

  private async attachBypassWorkletProbe(ctx: AudioContext): Promise<void> {
    this.bypassProbeActive = false;
    this.bypassProbeNode = null;
    this.bypassProbeZeroGain = null;
    if (
      typeof AudioWorkletNode === 'undefined' ||
      typeof Blob === 'undefined' ||
      typeof URL === 'undefined' ||
      !ctx.audioWorklet ||
      !this.masterSplitGain ||
      !this.analyser
    ) {
      return;
    }
    const workletSrc = `
      class AcousticBypassProbe extends AudioWorkletProcessor {
        constructor() {
          super();
          this.winSize = 2048;
          this.inBuf = new Float32Array(this.winSize);
          this.outBuf = new Float32Array(this.winSize);
          this.writeIdx = 0;
          this.inPeak = 0;
          this.outPeak = 0;
          this.inSumSq = 0;
          this.outSumSq = 0;
          this.sampleCounter = 0;
          this.lastFrame = -1;
          this.wasActive = false;
          this.underruns = 0;
          this.overflows = 0;
        }
        process(inputs) {
          const inCh = inputs[0] && inputs[0][0];
          const outCh = inputs[1] && inputs[1][0];
          const len = inCh ? inCh.length : (outCh ? outCh.length : 128);
          if (this.lastFrame >= 0 && currentFrame !== this.lastFrame + len) {
            this.underruns++;
          }
          this.lastFrame = currentFrame;
          let qInPeak = 0;
          let qOutPeak = 0;
          for (let i = 0; i < len; i++) {
            const x = inCh ? inCh[i] : 0;
            const y = outCh ? outCh[i] : 0;
            const ax = x < 0 ? -x : x;
            const ay = y < 0 ? -y : y;
            if (ax > qInPeak) qInPeak = ax;
            if (ay > qOutPeak) qOutPeak = ay;
            if (ax >= 0.999 || ay >= 0.999) this.overflows++;
            this.inSumSq += x * x;
            this.outSumSq += y * y;
            this.inBuf[this.writeIdx] = x;
            this.outBuf[this.writeIdx] = y;
            this.writeIdx++;
            if (this.writeIdx >= this.winSize) this.writeIdx = 0;
          }
          if (qInPeak > this.inPeak) this.inPeak = qInPeak;
          if (qOutPeak > this.outPeak) this.outPeak = qOutPeak;
          if (this.wasActive && qInPeak === 0 && qOutPeak === 0) {
            this.underruns++;
          }
          if (qInPeak > 0.0005) this.wasActive = true;
          this.sampleCounter += len;
          if (this.sampleCounter >= this.winSize) {
            const n = this.sampleCounter;
            const inRms = Math.sqrt(this.inSumSq / n);
            const outRms = Math.sqrt(this.outSumSq / n);
            let corr = null;
            let lag = 0;
            if (inRms > 0.0001 && outRms > 0.0001) {
              let bestCorr = -2;
              for (let l = 0; l <= 8; l++) {
                let sXY = 0, sXX = 0, sYY = 0;
                for (let k = l; k < this.winSize; k++) {
                  const xv = this.inBuf[k - l];
                  const yv = this.outBuf[k];
                  sXY += xv * yv;
                  sXX += xv * xv;
                  sYY += yv * yv;
                }
                const denom = Math.sqrt(sXX * sYY);
                const r = denom > 1e-12 ? sXY / denom : 0;
                if (r > bestCorr) { bestCorr = r; lag = l; }
              }
              corr = Math.max(-1, Math.min(1, bestCorr));
            }
            this.port.postMessage({
              inPeak: this.inPeak,
              inRms,
              outPeak: this.outPeak,
              outRms,
              correlation: corr,
              lagSamples: lag,
              underrunCount: this.underruns,
              overflowCount: this.overflows,
            });
            this.inPeak = 0;
            this.outPeak = 0;
            this.inSumSq = 0;
            this.outSumSq = 0;
            this.sampleCounter = 0;
          }
          return true;
        }
      }
      registerProcessor('acoustic-bypass-probe', AcousticBypassProbe);
    `;
    let blobUrl: string | null = null;
    try {
      blobUrl = URL.createObjectURL(new Blob([workletSrc], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(blobUrl);
      if (this.ctx !== ctx || !this.masterSplitGain || !this.analyser) return;
      const probe = new AudioWorkletNode(ctx, 'acoustic-bypass-probe', {
        numberOfInputs: 2,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      const zero = ctx.createGain();
      zero.gain.value = 0;
      this.masterSplitGain.connect(probe, 0, 0);
      this.analyser.connect(probe, 0, 1);
      probe.connect(zero);
      zero.connect(ctx.destination);
      probe.port.onmessage = (ev) => {
        const d = ev.data as {
          inPeak: number;
          inRms: number;
          outPeak: number;
          outRms: number;
          correlation: number | null;
          lagSamples: number;
          underrunCount: number;
          overflowCount: number;
        };
        this.bypassMetrics = {
          inputPeak: d.inPeak,
          inputRms: d.inRms,
          outputPeak: d.outPeak,
          outputRms: d.outRms,
          correlation: d.correlation,
          lagSamples: d.lagSamples,
          underrunCount: d.underrunCount,
          overflowCount: d.overflowCount,
        };
      };
      this.bypassProbeNode = probe;
      this.bypassProbeZeroGain = zero;
      this.bypassProbeActive = true;
    } catch {
      this.bypassProbeActive = false;
    } finally {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    }
  }

  public updateDspState(params: DspParamsSnapshot): void {
    this.lastDspParams = params;
    if (!this.ctx || !this.wetPreGain || !this.wetOutGain || !this.dryBypassGain) return;
    if (this.ctx.state === 'suspended' && this.currentSource !== 'off') {
      void this.ctx.resume().catch(() => {});
    }
    this.applyParamsToNodes(this.ctx, params);
  }

  private setParam(param: AudioParam, value: number, now: number, tau: number, immediate: boolean): void {
    if (immediate || now < 0.05) {
      param.setValueAtTime(value, now);
    } else {
      param.setTargetAtTime(value, now, tau);
    }
  }

  private applyParamsToNodes(ctx: AudioContext, params: DspParamsSnapshot, immediate = false): void {
    if (!this.wetPreGain || !this.wetOutGain || !this.dryBypassGain) return;
    const now = ctx.currentTime;

    if (params.dspEnabled) {
      this.setParam(this.wetOutGain.gain, 1, now, 0.015, immediate);
      this.setParam(this.dryBypassGain.gain, 0, now, 0.015, immediate);
    } else {
      this.setParam(this.wetOutGain.gain, 0, now, 0.015, immediate);
      this.setParam(this.dryBypassGain.gain, 1, now, 0.015, immediate);
    }

    const preLinear = Math.pow(10, clamp(params.preGainDb, -24, 12) / 20);
    this.setParam(this.wetPreGain.gain, preLinear, now, 0.015, immediate);

    const activeR = params.bandsR;
    const nyquist = ctx.sampleRate * 0.48;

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

    // Apply active FX modules (inactive stages remain strictly unity / bypassed)
    let hpfActive = false;
    let lpfActive = false;
    let hpfFreq = 15;
    let lpfFreq = nyquist;
    let tiltDb = 0;
    let tiltPivot = 1000;
    let tapeBumpDb = 0;
    let exciterFreq = 4800;
    let exciterShelfDb = 0;
    let deHarshCenter = 3600;
    let deHarshGain = 0;
    let drive = 0;
    let biasPct = 0;
    let quantBits = 24;
    let quantMix = 0;
    let compActive = false;
    let compThresh = 0;
    let compRatio = 1;
    let compAttack = 0.015;
    let transientActive = false;
    let transientAttackDb = 0;
    let limiterActive = false;
    let limThresh = 0;
    let limRelease = 0.08;
    let midDb = 0;
    let sidePct = 100;
    let crossfeedPct = 0;
    let crossfeedCutoff = 720;
    let crossfeedDelayMs = 0.3;
    let chorusRate = 0.8;
    let chorusDepthMs = 0;
    let chorusWet = 0;
    let delayTimeL = 0.14;
    let delayTimeR = 0.21;
    let delayFb = 0;
    let delayWet = 0;
    let reverbPreDelaySec = 0;
    let reverbDecay = 1.1;
    let reverbDampHz = 8400;
    let reverbWet = 0;
    let panVal = 0;
    let trimDb = 0;

    for (const mod of params.modules) {
      if (!mod.enabled) continue;
      if (mod.type === 'Subsonic HPF / LPF') {
        hpfActive = true;
        hpfFreq = Math.max(hpfFreq, mod.params.hpf ?? 24);
        const targetLpf = mod.params.lpf ?? nyquist;
        if (targetLpf < nyquist) {
          lpfActive = true;
          lpfFreq = Math.min(lpfFreq, targetLpf);
        }
      } else if (mod.type === 'Tilt Tone Control') {
        tiltDb += mod.params.tilt ?? 0;
        tiltPivot = mod.params.pivot ?? 1000;
      } else if (mod.type === 'De-Harshness Dynamic') {
        deHarshCenter = mod.params.center ?? 3600;
        deHarshGain -= clamp(mod.params.amount ?? 3.5, 0, 12);
      } else if (mod.type === 'Tube Simulator') {
        const tubeMix = clamp((mod.params.mix ?? 60) / 100, 0, 1);
        drive = Math.max(drive, (mod.params.drive ?? 20) * tubeMix);
        biasPct = (mod.params.bias ?? 0) * tubeMix;
        tiltDb += (mod.params.tone ?? 0) * tubeMix * 0.5;
      } else if (mod.type === 'Tape Saturation') {
        drive = Math.max(drive, (mod.params.saturation ?? 25) * 0.7);
        tapeBumpDb += mod.params.headBump ?? 0;
        const hfRoll = mod.params.hfRoll ?? nyquist;
        if (hfRoll < nyquist) {
          lpfActive = true;
          lpfFreq = Math.min(lpfFreq, hfRoll);
        }
      } else if (mod.type === 'Harmonic Exciter') {
        const excMix = clamp((mod.params.mix ?? 30) / 100, 0, 1);
        const harm = mod.params.harmonics ?? 26;
        drive = Math.max(drive, harm * excMix * 0.6);
        exciterFreq = mod.params.freq ?? 4800;
        exciterShelfDb += (harm / 100) * excMix * 4.5;
      } else if (mod.type === 'Bit & Rate Reducer') {
        quantBits = clamp(mod.params.bits ?? 12, 4, 24);
        quantMix = Math.max(quantMix, clamp(mod.params.mix ?? 40, 0, 100));
        const rateDiv = clamp(mod.params.downsample ?? 1, 1, 16);
        if (rateDiv > 1) {
          lpfActive = true;
          lpfFreq = Math.min(lpfFreq, clamp((ctx.sampleRate / 2) / rateDiv, 900, nyquist));
        }
      } else if (mod.type === 'Vinyl Texture') {
        const wear = clamp(mod.params.wear ?? 25, 0, 100);
        const flutter = clamp(mod.params.flutter ?? 18, 0, 100);
        if (wear > 0) {
          hpfActive = true;
          lpfActive = true;
          hpfFreq = Math.max(hpfFreq, 35 + wear * 1.4);
          lpfFreq = Math.min(lpfFreq, Math.max(3500, 17500 - wear * 110));
        }
        if (flutter > 0) {
          chorusRate = 1.6;
          chorusDepthMs = Math.max(chorusDepthMs, (flutter / 100) * 1.8);
          chorusWet = Math.max(chorusWet, 0.35);
        }
      } else if (mod.type === 'Analog BBD Chorus') {
        chorusRate = clamp(mod.params.rate ?? 0.8, 0.1, 5.0);
        chorusDepthMs = Math.max(chorusDepthMs, clamp((mod.params.depth ?? 32) / 100, 0, 1) * 3.5);
        chorusWet = Math.max(chorusWet, clamp((mod.params.mix ?? 28) / 100, 0, 0.85));
      } else if (mod.type === 'Multiband Comp') {
        compActive = true;
        compThresh = mod.params.threshold ?? -18;
        compRatio = mod.params.ratio ?? 3;
        compAttack = (mod.params.attack ?? 15) / 1000;
        trimDb += mod.params.makeup ?? 0;
      } else if (mod.type === 'Transient Shaper') {
        const tMix = clamp((mod.params.mix ?? 100) / 100, 0, 1);
        transientAttackDb += ((mod.params.attack ?? 0) / 100) * 4.5 * tMix;
        if (Math.abs(transientAttackDb) >= 0.05) {
          transientActive = true;
        }
      } else if (mod.type === 'Master Limiter') {
        limiterActive = true;
        limThresh = mod.params.ceiling ?? -0.3;
        limRelease = (mod.params.release ?? 80) / 1000;
        trimDb += (mod.params.drive ?? 0) * 0.5;
      } else if (mod.type === 'M/S Stereo Widener') {
        sidePct = mod.params.width ?? 100;
        midDb += mod.params.center ?? 0;
      } else if (mod.type === 'Crossfeed Matrix') {
        crossfeedPct = clamp(mod.params.feed ?? 35, 0, 100);
        crossfeedCutoff = clamp(mod.params.cutoff ?? 720, 300, 2000);
        crossfeedDelayMs = clamp(mod.params.delay ?? 0.3, 0.1, 0.8);
      } else if (mod.type === 'Precision Stereo Delay') {
        delayTimeL = (mod.params.timeL ?? 140) / 1000;
        delayTimeR = (mod.params.timeR ?? mod.params.timeL ?? 210) / 1000;
        delayFb = clamp((mod.params.feedback ?? 20) / 100, 0, 0.85);
        delayWet = clamp((mod.params.mix ?? 15) / 100, 0, 0.6);
      } else if (mod.type === 'Studio Room Reverb' || mod.type === 'Concert Hall') {
        reverbPreDelaySec = clamp((mod.params.preDelay ?? 0) / 1000, 0, 0.15);
        reverbDecay = clamp(mod.params.decay ?? 1.1, 0.2, 5.0);
        reverbDampHz = clamp(mod.params.damp ?? 8400, 1500, nyquist);
        reverbWet = Math.max(reverbWet, clamp((mod.params.mix ?? 15) / 100, 0, 0.6));
      } else if (mod.type === 'Channel Trim & Balance') {
        trimDb += mod.params.trim ?? 0;
        panVal = clamp((mod.params.balance ?? 0) / 100, -1, 1);
      }
    }

    if (this.hpfNode) {
      if (hpfActive) {
        if (this.hpfNode.type !== 'highpass') this.hpfNode.type = 'highpass';
        this.setParam(this.hpfNode.frequency, clamp(hpfFreq, 15, nyquist), now, 0.02, immediate);
      } else {
        if (this.hpfNode.type !== 'peaking') this.hpfNode.type = 'peaking';
        this.setParam(this.hpfNode.gain, 0, now, 0.01, immediate);
      }
    }
    if (this.lpfNode) {
      if (lpfActive) {
        if (this.lpfNode.type !== 'lowpass') this.lpfNode.type = 'lowpass';
        this.setParam(this.lpfNode.frequency, clamp(lpfFreq, 500, nyquist), now, 0.02, immediate);
      } else {
        if (this.lpfNode.type !== 'peaking') this.lpfNode.type = 'peaking';
        this.setParam(this.lpfNode.gain, 0, now, 0.01, immediate);
      }
    }
    if (this.tiltLowNode && this.tiltHighNode) {
      this.tiltLowNode.frequency.setTargetAtTime(clamp(tiltPivot, 200, 4000), now, 0.02);
      this.tiltHighNode.frequency.setTargetAtTime(clamp(tiltPivot, 200, 4000), now, 0.02);
      this.tiltLowNode.gain.setTargetAtTime(clamp(-tiltDb, -10, 10), now, 0.02);
      this.tiltHighNode.gain.setTargetAtTime(clamp(tiltDb, -10, 10), now, 0.02);
    }
    if (this.tapeBumpNode) {
      this.tapeBumpNode.gain.setTargetAtTime(clamp(tapeBumpDb, 0, 6), now, 0.02);
    }
    if (this.exciterShelfNode) {
      this.exciterShelfNode.frequency.setTargetAtTime(clamp(exciterFreq, 2000, nyquist), now, 0.02);
      this.exciterShelfNode.gain.setTargetAtTime(clamp(exciterShelfDb, 0, 6), now, 0.02);
    }
    if (this.deHarshNode) {
      this.deHarshNode.frequency.setTargetAtTime(clamp(deHarshCenter, 1200, nyquist), now, 0.02);
      this.deHarshNode.gain.setTargetAtTime(clamp(deHarshGain, -15, 0), now, 0.02);
    }
    if (this.shaperNode) {
      const shaperSig = drive <= 0.1 ? 'off' : `${drive.toFixed(1)}:${biasPct.toFixed(1)}`;
      if (shaperSig !== this.lastShaperSig) {
        this.shaperNode.curve = drive <= 0.1 ? null : this.makeTubeCurve(drive, biasPct);
        this.lastShaperSig = shaperSig;
      }
    }
    if (this.quantizerNode) {
      const quantSig = quantMix <= 0.1 ? 'off' : `${quantBits.toFixed(0)}:${quantMix.toFixed(0)}`;
      if (quantSig !== this.lastQuantSig) {
        this.quantizerNode.curve = quantMix <= 0.1 ? null : this.makeQuantizerCurve(quantBits, quantMix);
        this.lastQuantSig = quantSig;
      }
    }

    const anyDynamics = compActive || transientActive || limiterActive;
    this.dynamicsActive = anyDynamics;
    if (this.dynamicsBypassGain && this.dynamicsWetGain) {
      this.setParam(this.dynamicsBypassGain.gain, anyDynamics ? 0 : 1, now, 0.015, immediate);
      this.setParam(this.dynamicsWetGain.gain, anyDynamics ? 1 : 0, now, 0.015, immediate);
    }
    if (this.compressorNode) {
      this.compressorNode.threshold.setTargetAtTime(
        compActive ? clamp(compThresh, -60, 0) : 0,
        now,
        0.02
      );
      this.compressorNode.ratio.setTargetAtTime(compActive ? clamp(compRatio, 1, 20) : 1, now, 0.02);
      this.compressorNode.attack.setTargetAtTime(clamp(compAttack, 0.001, 0.5), now, 0.02);
    }
    if (this.transientCompNode && this.transientMakeupGain) {
      if (!transientActive) {
        this.transientCompNode.threshold.setTargetAtTime(0, now, 0.02);
        this.transientCompNode.ratio.setTargetAtTime(1, now, 0.02);
        this.transientMakeupGain.gain.setTargetAtTime(1, now, 0.02);
      } else {
        this.transientCompNode.threshold.setTargetAtTime(-24, now, 0.02);
        this.transientCompNode.ratio.setTargetAtTime(transientAttackDb > 0 ? 3.5 : 1.5, now, 0.02);
        this.transientMakeupGain.gain.setTargetAtTime(
          Math.pow(10, clamp(transientAttackDb, -6, 6) / 20),
          now,
          0.02
        );
      }
    }
    if (this.limiterNode) {
      this.limiterNode.knee.setTargetAtTime(0, now, 0.01);
      this.limiterNode.threshold.setTargetAtTime(
        limiterActive ? clamp(limThresh, -12, 0) : 0,
        now,
        0.02
      );
      this.limiterNode.ratio.setTargetAtTime(limiterActive ? 20 : 1, now, 0.02);
      this.limiterNode.release.setTargetAtTime(clamp(limRelease, 0.01, 0.5), now, 0.02);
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
    if (this.chorusLfo && this.chorusLfoDepthL && this.chorusLfoDepthR && this.chorusMix) {
      this.chorusLfo.frequency.setTargetAtTime(chorusRate, now, 0.02);
      this.chorusLfoDepthL.gain.setTargetAtTime(chorusDepthMs / 1000, now, 0.02);
      this.chorusLfoDepthR.gain.setTargetAtTime(-(chorusDepthMs / 1000), now, 0.02);
      this.chorusMix.gain.setTargetAtTime(chorusWet, now, 0.02);
    }
    if (
      this.delayNodeL &&
      this.delayNodeR &&
      this.delayFeedbackL &&
      this.delayFeedbackR &&
      this.delayMix
    ) {
      this.delayNodeL.delayTime.setTargetAtTime(clamp(delayTimeL, 0.001, 0.9), now, 0.03);
      this.delayNodeR.delayTime.setTargetAtTime(clamp(delayTimeR, 0.001, 0.9), now, 0.03);
      this.delayFeedbackL.gain.setTargetAtTime(delayFb, now, 0.03);
      this.delayFeedbackR.gain.setTargetAtTime(delayFb, now, 0.03);
      this.delayMix.gain.setTargetAtTime(delayWet, now, 0.03);
    }
    if (this.reverbPreDelay && this.reverbNode && this.reverbDamp && this.reverbMix) {
      this.reverbPreDelay.delayTime.setTargetAtTime(reverbPreDelaySec, now, 0.02);
      const sig = reverbDecay.toFixed(1);
      if (reverbWet > 0 && sig !== this.lastReverbSig) {
        this.reverbNode.buffer = this.makeImpulseResponse(ctx, reverbDecay);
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
    if (this.currentSource !== 'off') {
      this.pushLog('INPUT', 'info', `入力ソース停止 (${this.currentSource})`);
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
    if (this.lastDspParams) this.applyParamsToNodes(ctx, this.lastDspParams);
    this.pushLog('INPUT', 'info', 'ピンクノイズ試験信号を開始');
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
    if (this.lastDspParams) this.applyParamsToNodes(ctx, this.lastDspParams);
    this.pushLog('INPUT', 'info', 'シンセコード試験信号を開始');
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
    if (this.lastDspParams) this.applyParamsToNodes(ctx, this.lastDspParams);
    this.pushLog('INPUT', 'info', `音声ファイル再生開始: ${file.name}`);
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

  public areEndpointsSameCable(
    a: { deviceId: string; groupId?: string; label?: string; kind: 'audioinput' | 'audiooutput' },
    b: { deviceId: string; groupId?: string; label?: string; kind: 'audioinput' | 'audiooutput' }
  ): boolean {
    if (a.deviceId === b.deviceId && a.kind === b.kind && a.deviceId !== 'default') return true;
    const aLabel = a.label ?? '';
    const bLabel = b.label ?? '';
    const aCable = this.isVirtualCableName(aLabel);
    const bCable = this.isVirtualCableName(bLabel);
    if (!aCable && !bCable) return false;
    const aNorm = this.normalizeEndpointNameForPair(aLabel);
    const bNorm = this.normalizeEndpointNameForPair(bLabel);
    if (aNorm && bNorm && aNorm === bNorm) return true;
    if (a.groupId && b.groupId && a.groupId !== 'default' && a.groupId === b.groupId) return true;
    return false;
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
    if (deviceKind !== 'audioinput') {
      const err = `再生デバイス (${deviceLabel || deviceId}) は audiooutput のため getUserMedia() で直接入力取得できません。Windows録音デバイス (audioinput: CABLE Output 等) を選択してください。`;
      this.pushLog('INPUT', 'error', err);
      return { ok: false, error: err };
    }

    this.lastInputConfig = { deviceId, deviceLabel, deviceKind };
    if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const err = 'このブラウザはオーディオ入力キャプチャ (getUserMedia) に対応していません';
      this.pushLog('INPUT', 'error', err);
      return { ok: false, error: err };
    }

    const ctx = this.ensureContext();
    await this.resumeContextWithTimeout(ctx, 450);

    if (this.effectiveSinkId || this.outputDeviceId) {
      await this.applySinkId(ctx, this.effectiveSinkId || this.outputDeviceId);
    }
    this.stopSource();
    if (!this.masterSplitGain) {
      const err = 'DSPオーディオグラフが初期化されていません';
      this.pushLog('DSP', 'error', err);
      return { ok: false, error: err };
    }

    const resolvedInputId = deviceId;
    const isStereoMix = /stereo\s*mix|ステレオ\s*ミキサー/i.test(deviceLabel ?? '');

    if (isStereoMix) {
      const outLbl = this.effectiveSinkId || this.outputDeviceId || 'default';
      this.pushLog(
        'INPUT',
        'warn',
        `Stereo Mix 検出 (${deviceLabel}): Windows「既定の再生デバイス」のみ取得します (Realtek Digital Output等は対象外の場合あり / 現在の出力sink=${outLbl})`
      );
    }

    // Never drop exact deviceId to ideal (which silently falls back to system default mic!)
    const buildConstraints = (strictStereo: boolean): MediaTrackConstraints => {
      const c: MediaTrackConstraints & { voiceIsolation?: boolean } = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: strictStereo ? { exact: 2 } : { ideal: 2 },
      };
      if (strictStereo) {
        c.voiceIsolation = false;
      }
      if (resolvedInputId && resolvedInputId !== 'default') {
        c.deviceId = { exact: resolvedInputId };
      }
      return c;
    };

    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: buildConstraints(true) });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'OverconstrainedError') {
          this.pushLog(
            'INPUT',
            'warn',
            `制約緩和再試行 (deviceId exact維持 / ${resolvedInputId}): ${(err as OverconstrainedError).constraint || 'OverconstrainedError'}`
          );
          stream = await navigator.mediaDevices.getUserMedia({ audio: buildConstraints(false) });
        } else {
          throw err;
        }
      }

      const track = stream.getAudioTracks()[0];
      if (!track) {
        const err = '取得したMediaStreamに音声トラックが存在しません';
        this.pushLog('INPUT', 'error', err);
        return { ok: false, error: err };
      }

      const settings = track.getSettings?.() as (MediaTrackSettings & { voiceIsolation?: boolean }) | undefined;
      if (
        resolvedInputId &&
        resolvedInputId !== 'default' &&
        settings?.deviceId &&
        settings.deviceId !== resolvedInputId
      ) {
        for (const t of stream.getTracks()) t.stop();
        const err = `要求した入力デバイス (${resolvedInputId}) と実際に取得されたデバイス (${settings.deviceId}) が一致しません`;
        this.pushLog('INPUT', 'error', err);
        return { ok: false, error: err };
      }

      this.appliedInputConstraints = {
        deviceId: settings?.deviceId ?? resolvedInputId ?? null,
        channelCount: settings?.channelCount ?? null,
        sampleRate: settings?.sampleRate ?? null,
        echoCancellation:
          typeof settings?.echoCancellation === 'boolean' ? settings.echoCancellation : null,
        noiseSuppression:
          typeof settings?.noiseSuppression === 'boolean' ? settings.noiseSuppression : null,
        autoGainControl:
          typeof settings?.autoGainControl === 'boolean' ? settings.autoGainControl : null,
        voiceIsolation:
          typeof settings?.voiceIsolation === 'boolean' ? settings.voiceIsolation : null,
      };

      const processingActive: string[] = [];
      if (this.appliedInputConstraints.echoCancellation === true) processingActive.push('AEC=ON');
      if (this.appliedInputConstraints.noiseSuppression === true) processingActive.push('NS=ON');
      if (this.appliedInputConstraints.autoGainControl === true) processingActive.push('AGC=ON');
      if (this.appliedInputConstraints.voiceIsolation === true) processingActive.push('VI=ON');
      if (processingActive.length > 0) {
        this.pushLog(
          'INPUT',
          'warn',
          `ブラウザ/OSの音声処理が残存しています (${processingActive.join(', ')}) — 周波数特性に影響する可能性があります`
        );
      }
      if (
        this.appliedInputConstraints.channelCount !== null &&
        this.appliedInputConstraints.channelCount < 2
      ) {
        this.pushLog(
          'INPUT',
          'warn',
          `入力がモノラル (${this.appliedInputConstraints.channelCount}ch) で取得されました — Windowsサウンド録音設定の2ch構成を確認してください`
        );
      }

      const activeLabel = track.label || deviceLabel || '入力デバイス';

      // Align AudioContext sampleRate to captured input stream (await close() first to prevent WASAPI contention)
      const trackSr = settings?.sampleRate;
      let activeCtx = ctx;
      if (trackSr && trackSr > 0 && activeCtx.sampleRate !== trackSr) {
        this.pushLog(
          'DSP',
          'info',
          `入力サンプルレート (${trackSr}Hz) に合わせてAudioContextを再構築 (旧=${activeCtx.sampleRate}Hz)`
        );
        if (this.sinkAudioEl) {
          this.sinkAudioEl.pause();
          this.sinkAudioEl.srcObject = null;
          this.sinkAudioEl = null;
        }
        this.sinkStreamDest = null;
        this.usingElementSink = false;
        this.ctx = null;
        try {
          await activeCtx.close();
        } catch {
          // ignore close errors
        }
        activeCtx = this.ensureContext(trackSr);
        await this.resumeContextWithTimeout(activeCtx, 450);
        if (this.effectiveSinkId || this.outputDeviceId) {
          await this.applySinkId(activeCtx, this.effectiveSinkId || this.outputDeviceId);
        }
        if (activeCtx.sampleRate !== trackSr) {
          this.pushLog(
            'DSP',
            'warn',
            `ブラウザがAudioContext=${activeCtx.sampleRate}Hzを維持 (入力=${trackSr}Hz) — リサンプリング発生の可能性`
          );
        }
      }

      if (!this.masterSplitGain) {
        const err = 'DSPオーディオグラフが初期化されていません';
        this.pushLog('DSP', 'error', err);
        return { ok: false, error: err };
      }

      this.resetBypassDiagnostics();
      const src = activeCtx.createMediaStreamSource(stream);
      src.connect(this.masterSplitGain);
      this.mediaStream = stream;
      this.sourceNode = src;
      this.currentFileName = activeLabel;
      this.currentSource = 'virtual_cable';
      if (this.lastDspParams) {
        this.applyParamsToNodes(activeCtx, this.lastDspParams, true);
      }

      this.pushLog(
        'INPUT',
        'info',
        `入力接続完了 [kind=audioinput]: ${activeLabel} (id=${this.appliedInputConstraints.deviceId}, state=${track.readyState}, ch=${this.appliedInputConstraints.channelCount ?? '?'}, inSR=${trackSr ?? '?'}Hz, dspSR=${activeCtx.sampleRate}Hz, AEC=${String(this.appliedInputConstraints.echoCancellation)}, NS=${String(this.appliedInputConstraints.noiseSuppression)}, AGC=${String(this.appliedInputConstraints.autoGainControl)}, VI=${String(this.appliedInputConstraints.voiceIsolation)})`
      );
      return { ok: true, label: activeLabel };
    } catch (err) {
      const msg =
        err instanceof Error
          ? `${err.name}: ${err.message}`
          : '入力デバイスへのアクセスが拒否されました';
      this.pushLog('INPUT', 'error', `入力キャプチャ失敗 (id=${resolvedInputId}): ${msg}`);
      return {
        ok: false,
        error: msg,
      };
    }
  }

  public async setOutputDevice(
    deviceId: string,
    deviceKind: 'audioinput' | 'audiooutput' = 'audiooutput',
    deviceLabel?: string
  ): Promise<{ ok: boolean; resolvedLabel?: string; effectiveDeviceId?: string; error?: string }> {
    if (deviceKind !== 'audiooutput') {
      const err = `録音デバイス (${deviceLabel || deviceId}) は audioinput のため出力先 (setSinkId) に指定できません。再生デバイス (audiooutput: CABLE Input 等) を選択してください。`;
      this.lastOutputError = err;
      this.pushLog('OUTPUT', 'error', err);
      return { ok: false, error: err };
    }

    const ctx = this.ensureContext();
    // Non-blocking resume so auto-sync during mount never hangs waiting for a user gesture
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    let resolvedLabel = deviceLabel;
    if (
      deviceId &&
      deviceId !== 'default' &&
      typeof navigator !== 'undefined' &&
      navigator.mediaDevices?.enumerateDevices
    ) {
      try {
        const allDevices = await navigator.mediaDevices.enumerateDevices();
        const match = allDevices.find((d) => d.kind === 'audiooutput' && d.deviceId === deviceId);
        if (!match) {
          const err = `出力デバイス (${deviceLabel || deviceId}) が Windows audiooutput 一覧に見つかりません`;
          this.lastOutputError = err;
          this.pushLog('OUTPUT', 'error', err);
          return { ok: false, error: err };
        }
        if (match.label) resolvedLabel = match.label;
      } catch {
        // ignore enumerate failure and let applySinkId validate
      }
    }

    this.outputDeviceId = deviceId;
    this.outputDeviceKind = 'audiooutput';
    this.effectiveSinkId = deviceId;

    const res = await this.applySinkId(ctx, deviceId);
    if (res.ok) {
      this.pushLog(
        'OUTPUT',
        'info',
        `出力デバイス設定完了 [kind=audiooutput]: ${resolvedLabel || deviceId || 'default'} (id=${deviceId || 'default'})`
      );
    }
    if (this.lastDspParams) {
      this.applyParamsToNodes(ctx, this.lastDspParams);
    }
    return {
      ok: res.ok,
      resolvedLabel,
      effectiveDeviceId: deviceId,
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
    const prevInputConfig = this.lastInputConfig;
    this.stopSource();
    if (this.sinkAudioEl) {
      this.sinkAudioEl.pause();
      this.sinkAudioEl.srcObject = null;
      this.sinkAudioEl = null;
    }
    this.sinkStreamDest = null;
    this.usingElementSink = false;

    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
      this.mediaAudioEl = null;
      this.mediaSourceNode = null;
    }
    this.pushLog('DSP', 'info', 'DSPオーディオエンジンを再初期化しました');

    if (prevSource === 'pink_noise') {
      this.startPinkNoise();
    } else if (prevSource === 'warm_chord') {
      this.startWarmChord();
    } else if (prevSource === 'virtual_cable' && prevInputConfig) {
      void this.startVirtualCableInput(
        prevInputConfig.deviceId,
        prevInputConfig.deviceLabel,
        prevInputConfig.deviceKind
      );
    }
  }

  public getPipelineDiagnostics(): PipelineDiagnostics {
    const track = this.mediaStream?.getAudioTracks()[0] ?? null;
    const settings = track?.getSettings?.();
    const levels = this.getIoLevelsDb();
    const params = this.lastDspParams;

    const activeEqBandCount = params
      ? params.bandsL.filter((b) => Math.abs(b.gainDb) >= 0.05).length +
        params.bandsR.filter((b) => Math.abs(b.gainDb) >= 0.05).length
      : 0;
    const enabledModules = params ? params.modules.filter((m) => m.enabled) : [];

    const sinkCtx = this.ctx as AudioContextWithSinkId | null;
    const appliedSinkId = this.usingElementSink
      ? this.sinkAudioEl?.sinkId ?? this.effectiveSinkId
      : typeof sinkCtx?.sinkId === 'string'
      ? sinkCtx.sinkId
      : this.effectiveSinkId;

    return {
      input: {
        active: this.currentSource !== 'off',
        sourceType: this.currentSource,
        label: this.currentFileName,
        trackState: track ? track.readyState : 'none',
        trackMuted: track ? track.muted : false,
        trackEnabled: track ? track.enabled : false,
        isStereoMix: /stereo\s*mix|ステレオ\s*ミキサー/i.test(this.currentFileName ?? ''),
        resolvedDeviceId: settings?.deviceId ?? this.lastInputConfig?.deviceId ?? null,
        channelCount: settings?.channelCount ?? null,
        sampleRate: settings?.sampleRate ?? null,
        appliedConstraints: { ...this.appliedInputConstraints },
      },
      dsp: {
        contextState: this.ctx ? this.ctx.state : 'uninitialized',
        sampleRate: this.getSampleRate(),
        dspEnabled: params?.dspEnabled ?? true,
        graphConnected: Boolean(
          this.ctx &&
            this.masterSplitGain &&
            this.wetPreGain &&
            this.wetOutGain &&
            this.analyser &&
            this.outputSinkGain &&
            this.eqNodesL.length === 32 &&
            this.eqNodesR.length === 32
        ),
        preGainDb: params?.preGainDb ?? 0,
        activeEqBandCount,
        enabledFxCount: enabledModules.length,
        enabledFxTypes: enabledModules.map((m) => m.type),
        inputDb: levels.inputDb,
        outputDb: levels.outputDb,
      },
      output: {
        configuredDeviceId: this.outputDeviceId,
        configuredKind: this.outputDeviceKind,
        effectiveSinkId: this.effectiveSinkId,
        appliedSinkId,
        sinkRouteMode: this.usingElementSink
          ? 'element_fallback'
          : typeof sinkCtx?.setSinkId === 'function'
          ? 'direct_context'
          : 'default',
        sinkSupported: this.isSinkSelectionSupported(),
        lastError: this.lastOutputError,
      },
    };
  }

  public resetBypassDiagnostics(): void {
    this.bypassMetrics = {
      inputPeak: 0,
      inputRms: 0,
      outputPeak: 0,
      outputRms: 0,
      correlation: null,
      lagSamples: 0,
      underrunCount: 0,
      overflowCount: 0,
    };
  }

  public getBypassDiagnostics(): BypassDiagnosticSnapshot {
    const diag = this.getPipelineDiagnostics();
    const toDb = (lin: number) => (lin <= 0.0001 ? -60 : clamp(20 * Math.log10(lin), -60, 0));

    let {
      inputPeak,
      inputRms,
      outputPeak,
      outputRms,
      correlation,
      lagSamples,
      underrunCount,
      overflowCount,
    } = this.bypassMetrics;

    if (!this.bypassProbeActive && this.currentSource !== 'off' && this.inputAnalyser && this.analyser) {
      this.inputAnalyser.getFloatTimeDomainData(this.levelScratch);
      this.analyser.getFloatTimeDomainData(this.outTimeScratch);
      const n = Math.min(this.levelScratch.length, this.outTimeScratch.length);
      let inSq = 0;
      let outSq = 0;
      inputPeak = 0;
      outputPeak = 0;
      for (let i = 0; i < n; i++) {
        const x = this.levelScratch[i];
        const y = this.outTimeScratch[i];
        const ax = Math.abs(x);
        const ay = Math.abs(y);
        if (ax > inputPeak) inputPeak = ax;
        if (ay > outputPeak) outputPeak = ay;
        if (ax >= 0.999 || ay >= 0.999) overflowCount++;
        inSq += x * x;
        outSq += y * y;
      }
      inputRms = Math.sqrt(inSq / n);
      outputRms = Math.sqrt(outSq / n);
      if (inputRms > 0.0001 && outputRms > 0.0001) {
        let bestR = -2;
        let bestL = 0;
        for (let l = 0; l <= 8; l++) {
          let sXY = 0;
          let sXX = 0;
          let sYY = 0;
          for (let k = l; k < n; k++) {
            const xv = this.levelScratch[k - l];
            const yv = this.outTimeScratch[k];
            sXY += xv * yv;
            sXX += xv * xv;
            sYY += yv * yv;
          }
          const den = Math.sqrt(sXX * sYY);
          const r = den > 1e-12 ? sXY / den : 0;
          if (r > bestR) {
            bestR = r;
            bestL = l;
          }
        }
        correlation = clamp(bestR, -1, 1);
        lagSamples = bestL;
      } else {
        correlation = null;
        lagSamples = 0;
      }
    }

    return {
      active: this.currentSource !== 'off',
      dspEnabled: diag.dsp.dspEnabled,
      probeMode: this.bypassProbeActive ? 'worklet' : 'analyser_fallback',
      inputDeviceId: diag.input.resolvedDeviceId ?? this.lastInputConfig?.deviceId ?? 'none',
      inputDeviceKind: 'audioinput',
      outputDeviceId: diag.output.configuredDeviceId || 'default',
      outputDeviceKind: diag.output.configuredKind,
      appliedSinkId: diag.output.appliedSinkId || 'default',
      inputSampleRate: diag.input.sampleRate,
      dspSampleRate: diag.dsp.sampleRate,
      inputChannelCount: diag.input.channelCount,
      outputChannelCount: this.ctx?.destination.channelCount ?? 2,
      inputPeakDb: toDb(inputPeak),
      inputRmsDb: toDb(inputRms),
      outputPeakDb: toDb(outputPeak),
      outputRmsDb: toDb(outputRms),
      correlation,
      lagSamples,
      underrunCount,
      overflowCount,
      appliedConstraints: diag.input.appliedConstraints,
    };
  }

  public logBypassReport(): BypassDiagnosticSnapshot {
    const snap = this.getBypassDiagnostics();
    const corrStr = snap.correlation === null ? 'N/A(無音)' : snap.correlation.toFixed(4);
    this.pushLog(
      'VERIFY',
      snap.underrunCount > 0 || (snap.correlation !== null && !snap.dspEnabled && snap.correlation < 0.98)
        ? 'warn'
        : 'info',
      `バイパス診断: in=[${snap.inputDeviceKind}:${snap.inputDeviceId}, ${snap.inputSampleRate ?? '?'}Hz/${snap.inputChannelCount ?? '?'}ch, Peak=${snap.inputPeakDb.toFixed(1)}dB, RMS=${snap.inputRmsDb.toFixed(1)}dB] -> out=[${snap.outputDeviceKind}:${snap.appliedSinkId}, ${snap.dspSampleRate}Hz/${snap.outputChannelCount}ch, Peak=${snap.outputPeakDb.toFixed(1)}dB, RMS=${snap.outputRmsDb.toFixed(1)}dB] | 相関r=${corrStr} (lag=${snap.lagSamples}smp) | underrun=${snap.underrunCount}, clip=${snap.overflowCount}`
    );
    return snap;
  }

  public async verifySignalPath(
    selectedOutputKey: string
  ): Promise<{ ok: boolean; summary: string }> {
    const ctx = this.ensureContext();
    await this.resumeContextWithTimeout(ctx, 450);

    if (this.lastDspParams) {
      this.applyParamsToNodes(ctx, this.lastDspParams);
    }

    const diag = this.getPipelineDiagnostics();
    const bypass = this.logBypassReport();
    const issues: string[] = [];

    if (!diag.dsp.graphConnected) {
      issues.push('DSPグラフが未接続です');
    }
    if (diag.dsp.contextState !== 'running') {
      issues.push(`AudioContext状態が ${diag.dsp.contextState} です`);
    }
    if (diag.input.sourceType === 'virtual_cable' && diag.input.trackState !== 'live') {
      issues.push(`仮想ケーブル入力トラックが停止中です (state=${diag.input.trackState})`);
    }
    if (diag.input.isStereoMix && diag.input.active && (diag.input.trackMuted || bypass.inputRmsDb <= -58)) {
      issues.push('Stereo Mixが無音またはミュート状態です（対象再生デバイスの音声が流れていません）');
    }
    if (
      diag.input.appliedConstraints.echoCancellation === true ||
      diag.input.appliedConstraints.noiseSuppression === true ||
      diag.input.appliedConstraints.autoGainControl === true ||
      diag.input.appliedConstraints.voiceIsolation === true
    ) {
      issues.push('入力音声処理 (AEC/NS/AGC/VI) が有効になっており特性が変化します');
    }
    if (
      diag.input.sampleRate &&
      diag.dsp.sampleRate &&
      diag.input.sampleRate !== diag.dsp.sampleRate
    ) {
      issues.push(`サンプルレート不一致 (入力=${diag.input.sampleRate}Hz, DSP=${diag.dsp.sampleRate}Hz)`);
    }
    if (selectedOutputKey && diag.output.sinkSupported) {
      const selectedRawId = selectedOutputKey.replace(/^(audioinput|audiooutput):/, '');
      if (selectedRawId && selectedRawId !== 'default' && !diag.output.configuredDeviceId) {
        issues.push('選択中の出力デバイスがDSP出力先に未同期です');
      }
      const expectedTarget =
        diag.output.effectiveSinkId === 'default' ? '' : diag.output.effectiveSinkId;
      const actualSink = diag.output.appliedSinkId === 'default' ? '' : diag.output.appliedSinkId;
      if (expectedTarget && actualSink && expectedTarget !== actualSink) {
        issues.push(`出力sinkIdが不一致です (expected=${expectedTarget}, actual=${actualSink})`);
      }
      if (diag.output.lastError) {
        issues.push(`出力エラー: ${diag.output.lastError}`);
      }
    }
    if (!diag.dsp.dspEnabled && bypass.correlation !== null && bypass.correlation < 0.98) {
      issues.push(`バイパス入出力相関低下 (r=${bypass.correlation.toFixed(3)}, lag=${bypass.lagSamples}smp)`);
    }
    if (bypass.underrunCount > 0) {
      issues.push(`バッファ欠落・アンダーラン検出 (${bypass.underrunCount}回)`);
    }

    if (issues.length > 0) {
      const summary = issues.join(' / ');
      this.pushLog('VERIFY', 'error', `経路検証で問題検出: ${summary}`);
      return { ok: false, summary };
    }

    const corrText = bypass.correlation === null ? '無音待機' : `r=${bypass.correlation.toFixed(3)}`;
    const summary = `経路正常 (${diag.dsp.sampleRate}Hz · ${diag.dsp.dspEnabled ? 'DSP稼働中' : 'BYPASS'} · ${corrText} · underrun=${bypass.underrunCount})`;
    return { ok: true, summary };
  }

  public getSource(): { type: MonitorSourceType; fileName: string | null } {
    return { type: this.currentSource, fileName: this.currentFileName };
  }

  public getGainReductionDb(): number {
    if (!this.dynamicsActive || !this.compressorNode || !this.limiterNode) return 0;
    const compGr = Math.abs(this.compressorNode.reduction || 0);
    const limGr = Math.abs(this.limiterNode.reduction || 0);
    return Math.min(24, compGr + limGr);
  }

  public getIoLevelsDb(): { inputDb: number; outputDb: number } {
    if (this.currentSource === 'off' || !this.inputAnalyser || !this.analyser) {
      return { inputDb: -60, outputDb: -60 };
    }
    if (this.bypassProbeActive) {
      const toDb = (lin: number) => (lin <= 0.0001 ? -60 : clamp(20 * Math.log10(lin), -60, 0));
      return {
        inputDb: toDb(this.bypassMetrics.inputRms),
        outputDb: toDb(this.bypassMetrics.outputRms),
      };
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
