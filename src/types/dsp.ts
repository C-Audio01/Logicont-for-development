export type TabId = 'eq' | 'fx_view' | 'fx_pick' | 'settings';
export type ChannelMode = 'L+R' | 'L' | 'R';
export type AbSlot = 'A' | 'B';
export type PresetCategoryFilter = 'All' | 'Favorites' | 'Stock' | 'Custom';
export type PresetSortMode = 'recent' | 'name' | 'favorites';
export type PresetTargetChannel = 'L+R' | 'L' | 'R' | 'L/R';

export type FxCategory =
  | 'All'
  | 'Dynamics'
  | 'Saturation'
  | 'Spatial'
  | 'Reverb'
  | 'Lo-Fi'
  | 'Analyzer'
  | 'Basics'
  | 'Delay'
  | 'Modulation'
  | 'Resonator'
  | 'Restoration'
  | 'Control';

export interface EqBand {
  id: string;
  freqHz: number; // 20..20000
  gainDb: number; // -20..20
  q: number; // 0.2..15
}

export interface EqPreset {
  id: string;
  name: string;
  category: 'Stock' | 'Custom';
  isFavorite: boolean;
  lastUsedEpochMs: number;
  preGainDb: number;
  targetChannel?: PresetTargetChannel;
  bandsL: EqBand[];
  bandsR: EqBand[] | null; // null when L+R linked or single-channel L preset
}

export interface FxModuleState {
  id: string;
  type: string;
  enabled: boolean;
  locked: boolean;
  expanded: boolean;
  params: Record<string, number>;
}

export interface FxPreset {
  id: string;
  name: string;
  category: 'Stock' | 'Custom';
  isFavorite: boolean;
  lastUsedEpochMs: number;
  modules: FxModuleState[];
}

export interface FxParamSpec {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  unit: string;
  decimals?: number;
}

export interface FxDefinition {
  type: string;
  category: Exclude<FxCategory, 'All'>;
  description: string;
  hasGrMeter?: boolean;
  params: FxParamSpec[];
}

export interface PipelineSlotState {
  // EQ state
  preGainDb: number;
  preGainLocked: boolean;
  eqLocked: boolean;
  chMode: ChannelMode;
  lastEditedChannel: 'L' | 'R';
  bandsL: EqBand[];
  bandsR: EqBand[];
  selectedBandIndex: number;
  activeEqPresetId: string | null;
  activeEqPresetName: string;
  eqModified: boolean;

  // FX state
  modules: FxModuleState[];
  activeFxPresetId: string | null;
  activeFxPresetName: string;
  fxModified: boolean;
}

export interface AppSettings {
  sampleRateHz: 48000 | 96000;
  longPressMs: 250 | 400 | 600;
  persistentNotification: boolean;
}
