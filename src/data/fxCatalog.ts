import type { FxCategory, FxDefinition, FxModuleState } from '../types/dsp';

export const FX_CATEGORIES: FxCategory[] = [
  'All',
  'Dynamics',
  'Saturation',
  'Spatial',
  'Reverb',
  'Lo-Fi',
  'Analyzer',
  'Basics',
  'Delay',
  'Modulation',
  'Resonator',
  'Restoration',
  'Control',
];

export const FX_CATALOG: FxDefinition[] = [
  // Dynamics
  {
    type: 'Multiband Comp',
    category: 'Dynamics',
    description: '3バンド分割コンプレッサー。帯域ごとのダイナミクスを独立制御。',
    hasGrMeter: true,
    params: [
      { key: 'threshold', label: 'Threshold', min: -40, max: 0, step: 0.5, defaultValue: -18, unit: 'dB', decimals: 1 },
      { key: 'ratio', label: 'Ratio', min: 1, max: 12, step: 0.2, defaultValue: 3.0, unit: ':1', decimals: 1 },
      { key: 'attack', label: 'Attack', min: 1, max: 100, step: 1, defaultValue: 15, unit: 'ms', decimals: 0 },
      { key: 'makeup', label: 'Makeup', min: 0, max: 12, step: 0.2, defaultValue: 2.0, unit: 'dB', decimals: 1 },
    ],
  },
  {
    type: 'Master Limiter',
    category: 'Dynamics',
    description: 'トゥルーピーク対応ブリックウォールリミッターでクリッピングを防止。',
    hasGrMeter: true,
    params: [
      { key: 'ceiling', label: 'Ceiling', min: -6, max: 0, step: 0.1, defaultValue: -0.3, unit: 'dB', decimals: 1 },
      { key: 'drive', label: 'Drive', min: 0, max: 12, step: 0.2, defaultValue: 1.5, unit: 'dB', decimals: 1 },
      { key: 'release', label: 'Release', min: 10, max: 500, step: 5, defaultValue: 80, unit: 'ms', decimals: 0 },
    ],
  },
  {
    type: 'Transient Shaper',
    category: 'Dynamics',
    description: 'アタック成分とサスティン成分を分離してパンチ感を調整。',
    hasGrMeter: true,
    params: [
      { key: 'attack', label: 'Attack', min: -100, max: 100, step: 2, defaultValue: 18, unit: '%', decimals: 0 },
      { key: 'sustain', label: 'Sustain', min: -100, max: 100, step: 2, defaultValue: -10, unit: '%', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },

  // Saturation
  {
    type: 'Tube Simulator',
    category: 'Saturation',
    description: '真空管特有の偶数次倍音と穏やかなソフトクリッピングを付加。',
    params: [
      { key: 'drive', label: 'Drive', min: 0, max: 100, step: 1, defaultValue: 24, unit: '%', decimals: 0 },
      { key: 'bias', label: 'Warmth Bias', min: -50, max: 50, step: 1, defaultValue: 12, unit: '%', decimals: 0 },
      { key: 'tone', label: 'Tone', min: -6, max: 6, step: 0.2, defaultValue: 0.8, unit: 'dB', decimals: 1 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 65, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Tape Saturation',
    category: 'Saturation',
    description: 'アナログ磁気テープのヒステリシス飽和と高域ロールオフを再現。',
    params: [
      { key: 'saturation', label: 'Saturation', min: 0, max: 100, step: 1, defaultValue: 28, unit: '%', decimals: 0 },
      { key: 'headBump', label: 'Head Bump', min: 0, max: 6, step: 0.2, defaultValue: 1.4, unit: 'dB', decimals: 1 },
      { key: 'hfRoll', label: 'HF Roll-off', min: 6000, max: 20000, step: 200, defaultValue: 15800, unit: 'Hz', decimals: 0 },
    ],
  },

  // Spatial
  {
    type: 'Crossfeed Matrix',
    category: 'Spatial',
    description: 'ヘッドホン再生時の左右分離感をスピーカー試聴に近い自然な音場へ補正。',
    params: [
      { key: 'feed', label: 'Crossfeed', min: 0, max: 100, step: 1, defaultValue: 35, unit: '%', decimals: 0 },
      { key: 'cutoff', label: 'LP Cutoff', min: 300, max: 2000, step: 20, defaultValue: 720, unit: 'Hz', decimals: 0 },
      { key: 'delay', label: 'ITD Delay', min: 0.1, max: 0.8, step: 0.05, defaultValue: 0.3, unit: 'ms', decimals: 2 },
    ],
  },
  {
    type: 'M/S Stereo Widener',
    category: 'Spatial',
    description: 'Mid/Sideバランス制御と低域モノラル化で音像の定位を維持したまま拡張。',
    params: [
      { key: 'width', label: 'Side Width', min: 0, max: 200, step: 2, defaultValue: 118, unit: '%', decimals: 0 },
      { key: 'bassMono', label: 'Bass Mono', min: 20, max: 250, step: 5, defaultValue: 90, unit: 'Hz', decimals: 0 },
      { key: 'center', label: 'Mid Gain', min: -6, max: 6, step: 0.2, defaultValue: 0.0, unit: 'dB', decimals: 1 },
    ],
  },

  // Reverb
  {
    type: 'Studio Room Reverb',
    category: 'Reverb',
    description: '初期反射を重視した透明度の高いアコースティック・スタジオ残響。',
    params: [
      { key: 'size', label: 'Room Size', min: 10, max: 100, step: 1, defaultValue: 38, unit: '%', decimals: 0 },
      { key: 'decay', label: 'Decay', min: 0.2, max: 4.5, step: 0.1, defaultValue: 1.1, unit: 's', decimals: 1 },
      { key: 'damp', label: 'HF Damp', min: 2000, max: 18000, step: 200, defaultValue: 8400, unit: 'Hz', decimals: 0 },
      { key: 'mix', label: 'Wet Mix', min: 0, max: 60, step: 1, defaultValue: 14, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Concert Hall',
    category: 'Reverb',
    description: '豊かな拡散感と自然な減衰を持つクラシックホール残響。',
    params: [
      { key: 'preDelay', label: 'Pre-Delay', min: 0, max: 80, step: 1, defaultValue: 22, unit: 'ms', decimals: 0 },
      { key: 'decay', label: 'Decay', min: 0.8, max: 6.0, step: 0.1, defaultValue: 2.4, unit: 's', decimals: 1 },
      { key: 'mix', label: 'Wet Mix', min: 0, max: 60, step: 1, defaultValue: 18, unit: '%', decimals: 0 },
    ],
  },

  // Lo-Fi
  {
    type: 'Bit & Rate Reducer',
    category: 'Lo-Fi',
    description: '量子化ビット深度とサンプルレートを下げてヴィンテージサンプラー質感を生成。',
    params: [
      { key: 'bits', label: 'Bit Depth', min: 4, max: 24, step: 1, defaultValue: 12, unit: 'bit', decimals: 0 },
      { key: 'downsample', label: 'Rate Div', min: 1, max: 16, step: 1, defaultValue: 2, unit: 'x', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 40, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Vinyl Texture',
    category: 'Lo-Fi',
    description: 'レコード盤の微細なワウフラッターと帯域制限を追加。',
    params: [
      { key: 'wear', label: 'Wear', min: 0, max: 100, step: 1, defaultValue: 25, unit: '%', decimals: 0 },
      { key: 'flutter', label: 'Flutter', min: 0, max: 100, step: 1, defaultValue: 18, unit: '%', decimals: 0 },
      { key: 'noise', label: 'Floor', min: -72, max: -24, step: 1, defaultValue: -54, unit: 'dB', decimals: 0 },
    ],
  },

  // Analyzer
  {
    type: 'LUFS Loudness Meter',
    category: 'Analyzer',
    description: 'EBU R128準拠の統合ラウドネス・トゥルーピーク監視ポイント。',
    params: [
      { key: 'target', label: 'Target', min: -24, max: -6, step: 0.5, defaultValue: -14.0, unit: 'LUFS', decimals: 1 },
      { key: 'window', label: 'Window', min: 1, max: 10, step: 1, defaultValue: 3, unit: 's', decimals: 0 },
    ],
  },
  {
    type: 'Phase Correlation',
    category: 'Analyzer',
    description: 'ステレオ位相差とモノラル互換性をリアルタイム監視。',
    params: [
      { key: 'smoothing', label: 'Smoothing', min: 10, max: 500, step: 10, defaultValue: 120, unit: 'ms', decimals: 0 },
    ],
  },

  // Basics
  {
    type: 'Subsonic HPF / LPF',
    category: 'Basics',
    description: '超低域の不要なDC/ランブル成分と超高域ノイズをシャープにカット。',
    params: [
      { key: 'hpf', label: 'HPF Freq', min: 15, max: 160, step: 1, defaultValue: 24, unit: 'Hz', decimals: 0 },
      { key: 'lpf', label: 'LPF Freq', min: 8000, max: 22000, step: 200, defaultValue: 20000, unit: 'Hz', decimals: 0 },
    ],
  },
  {
    type: 'Tilt Tone Control',
    category: 'Basics',
    description: '1kHzを支点に全帯域の明暗バランスを単一操作で滑らかに傾斜調整。',
    params: [
      { key: 'tilt', label: 'Tilt', min: -6, max: 6, step: 0.2, defaultValue: 0.0, unit: 'dB', decimals: 1 },
      { key: 'pivot', label: 'Pivot', min: 300, max: 3000, step: 50, defaultValue: 1000, unit: 'Hz', decimals: 0 },
    ],
  },

  // Delay
  {
    type: 'Precision Stereo Delay',
    category: 'Delay',
    description: 'L/R独立ミリ秒ディレイとクロスフィードバックによる空間エコー。',
    params: [
      { key: 'timeL', label: 'Delay L', min: 1, max: 800, step: 1, defaultValue: 140, unit: 'ms', decimals: 0 },
      { key: 'timeR', label: 'Delay R', min: 1, max: 800, step: 1, defaultValue: 210, unit: 'ms', decimals: 0 },
      { key: 'feedback', label: 'Feedback', min: 0, max: 85, step: 1, defaultValue: 22, unit: '%', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 60, step: 1, defaultValue: 15, unit: '%', decimals: 0 },
    ],
  },

  // Modulation
  {
    type: 'Analog BBD Chorus',
    category: 'Modulation',
    description: 'BBD素子を模した温かみのあるステレオコーラス変調。',
    params: [
      { key: 'rate', label: 'Rate', min: 0.1, max: 5.0, step: 0.1, defaultValue: 0.8, unit: 'Hz', decimals: 1 },
      { key: 'depth', label: 'Depth', min: 0, max: 100, step: 1, defaultValue: 32, unit: '%', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 28, unit: '%', decimals: 0 },
    ],
  },

  // Resonator
  {
    type: 'Harmonic Exciter',
    category: 'Resonator',
    description: '高域の倍音成分を精密に合成して空気感と輪郭を強調。',
    params: [
      { key: 'freq', label: 'Cutoff', min: 2000, max: 12000, step: 100, defaultValue: 4800, unit: 'Hz', decimals: 0 },
      { key: 'harmonics', label: 'Harmonics', min: 0, max: 100, step: 1, defaultValue: 26, unit: '%', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 30, unit: '%', decimals: 0 },
    ],
  },

  // Restoration
  {
    type: 'De-Harshness Dynamic',
    category: 'Restoration',
    description: '2kHz〜6kHzの耳障りな歯擦音・共振ピークのみを動的に抑制。',
    hasGrMeter: true,
    params: [
      { key: 'center', label: 'Center', min: 1800, max: 8000, step: 100, defaultValue: 3600, unit: 'Hz', decimals: 0 },
      { key: 'amount', label: 'Reduction', min: 0, max: 12, step: 0.2, defaultValue: 3.5, unit: 'dB', decimals: 1 },
    ],
  },

  // Control
  {
    type: 'Channel Trim & Balance',
    category: 'Control',
    description: '最終段のL/R出力バランス微調整と位相反転コントロール。',
    params: [
      { key: 'trim', label: 'Output Trim', min: -12, max: 6, step: 0.1, defaultValue: 0.0, unit: 'dB', decimals: 1 },
      { key: 'balance', label: 'L/R Balance', min: -100, max: 100, step: 1, defaultValue: 0, unit: '%', decimals: 0 },
    ],
  },
];

export function getFxDefinition(type: string): FxDefinition | undefined {
  return FX_CATALOG.find((item) => item.type === type);
}

export function createFxModuleFromType(type: string, overrides?: Partial<FxModuleState>): FxModuleState {
  const def = getFxDefinition(type);
  const params: Record<string, number> = {};
  if (def) {
    for (const p of def.params) {
      params[p.key] = p.defaultValue;
    }
  }
  return {
    id: `fx_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    type,
    enabled: true,
    locked: false,
    expanded: true,
    params,
    ...overrides,
  };
}
