import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Sliders, Layers, PlusCircle, Settings as SettingsIcon } from 'lucide-react';
import type {
  AbSlot,
  AppSettings,
  ChannelMode,
  EqBand,
  EqPreset,
  FxPreset,
  PipelineSlotState,
  TabId,
} from './types/dsp';
import { STOCK_EQ_PRESETS, STOCK_FX_PRESETS } from './data/stockPresets';
import { createFxModuleFromType } from './data/fxCatalog';
import { dspEngine, type MonitorSourceType } from './audio/dspEngine';
import {
  downloadTextFile,
  parseImportedPresetTxt,
  serializeBundleToTxt,
  serializeEqPresetToTxt,
  serializeFxPresetToTxt,
} from './utils/presetIo';
import { EqScreen } from './components/EqScreen';
import { FxPipelineScreen } from './components/FxPipelineScreen';
import { FxLibraryScreen } from './components/FxLibraryScreen';
import { SettingsScreen } from './components/SettingsScreen';
import type { AudioEndpointKind } from './components/DeveloperModePanel';
import { PresetBrowserSheet } from './components/PresetBrowserSheet';

const STORAGE_KEY = 'acoustic_dsp_console_v1';

function cloneBands(bands: EqBand[]): EqBand[] {
  return bands.map((b) => ({ ...b }));
}

function bandsDiffer(a: EqBand[], b: EqBand[]): boolean {
  if (a.length !== b.length) return true;
  for (let i = 0; i < a.length; i++) {
    if (
      Math.abs(a[i].freqHz - b[i].freqHz) > 0.5 ||
      Math.abs(a[i].gainDb - b[i].gainDb) > 0.05 ||
      Math.abs(a[i].q - b[i].q) > 0.01
    ) {
      return true;
    }
  }
  return false;
}

function detectShizukuConnected(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as {
    Shizuku?: unknown;
    __SHIZUKU_BRIDGE__?: unknown;
    AndroidDsp?: { isShizukuConnected?: () => boolean };
  };
  if (typeof win.AndroidDsp?.isShizukuConnected === 'function') {
    try {
      return Boolean(win.AndroidDsp.isShizukuConnected());
    } catch {
      return false;
    }
  }
  return Boolean(win.Shizuku || win.__SHIZUKU_BRIDGE__);
}

function formatKhz(hz: number): string {
  const khz = hz / 1000;
  return Number.isInteger(khz) ? `${khz}kHz` : `${Number(khz.toFixed(1))}kHz`;
}

function cleanAudioDeviceLabel(rawLabel: string): string {
  return rawLabel
    .replace(/^(Default|既定)\s*[-–:]\s*/i, '')
    .replace(/\s*\([^)]*\)\s*$/g, '')
    .trim();
}

function makeInitialSlotA(): PipelineSlotState {
  const eq = STOCK_EQ_PRESETS[1]; // Harman IE 2019 Target
  const fx = STOCK_FX_PRESETS[1]; // Analog Tube Headphone Stage
  return {
    preGainDb: eq.preGainDb,
    preGainLocked: false,
    eqLocked: false,
    chMode: 'L+R',
    lastEditedChannel: 'L',
    bandsL: cloneBands(eq.bandsL),
    bandsR: cloneBands(eq.bandsR ?? eq.bandsL),
    selectedBandIndex: 1,
    activeEqPresetId: eq.id,
    activeEqPresetName: eq.name,
    eqModified: false,
    modules: fx.modules.map((m) => ({ ...m, params: { ...m.params } })),
    activeFxPresetId: fx.id,
    activeFxPresetName: fx.name,
    fxModified: false,
  };
}

function makeInitialSlotB(): PipelineSlotState {
  const eq = STOCK_EQ_PRESETS[0]; // Flat Reference
  const fx = STOCK_FX_PRESETS[0]; // Transparent Mastering Bus
  return {
    preGainDb: eq.preGainDb,
    preGainLocked: false,
    eqLocked: false,
    chMode: 'L+R',
    lastEditedChannel: 'L',
    bandsL: cloneBands(eq.bandsL),
    bandsR: cloneBands(eq.bandsR ?? eq.bandsL),
    selectedBandIndex: 0,
    activeEqPresetId: eq.id,
    activeEqPresetName: eq.name,
    eqModified: false,
    modules: fx.modules.map((m) => ({ ...m, params: { ...m.params } })),
    activeFxPresetId: fx.id,
    activeFxPresetName: fx.name,
    fxModified: false,
  };
}

interface PersistedState {
  eqPresets: EqPreset[];
  fxPresets: FxPreset[];
  slotA: PipelineSlotState;
  slotB: PipelineSlotState;
  abSlot: AbSlot;
  dspEnabled: boolean;
  settings: AppSettings;
}

function sanitizeBands(raw: unknown, fallback: EqBand[]): EqBand[] {
  if (!Array.isArray(raw) || raw.length === 0) return fallback;
  const valid = raw.filter(
    (b): b is EqBand =>
      Boolean(b) &&
      typeof b === 'object' &&
      typeof (b as EqBand).freqHz === 'number' &&
      Number.isFinite((b as EqBand).freqHz) &&
      typeof (b as EqBand).gainDb === 'number' &&
      Number.isFinite((b as EqBand).gainDb) &&
      typeof (b as EqBand).q === 'number' &&
      Number.isFinite((b as EqBand).q)
  );
  return valid.length > 0 ? valid : fallback;
}

function migrateSlot(
  raw: Partial<PipelineSlotState> | undefined,
  fallback: PipelineSlotState
): PipelineSlotState {
  if (!raw || typeof raw !== 'object') return fallback;
  const bandsL = sanitizeBands(raw.bandsL, fallback.bandsL);
  const bandsR = sanitizeBands(raw.bandsR, fallback.bandsR);
  const modules = Array.isArray(raw.modules)
    ? raw.modules.filter((m) => Boolean(m) && typeof m === 'object' && typeof m.type === 'string')
    : fallback.modules;
  const chMode: ChannelMode =
    raw.chMode === 'L' || raw.chMode === 'R' || raw.chMode === 'L+R' ? raw.chMode : fallback.chMode;
  return {
    ...fallback,
    ...raw,
    preGainDb: typeof raw.preGainDb === 'number' && Number.isFinite(raw.preGainDb) ? raw.preGainDb : fallback.preGainDb,
    selectedBandIndex:
      typeof raw.selectedBandIndex === 'number' && Number.isFinite(raw.selectedBandIndex)
        ? raw.selectedBandIndex
        : fallback.selectedBandIndex,
    chMode,
    bandsL,
    bandsR,
    modules,
    eqLocked: typeof raw.eqLocked === 'boolean' ? raw.eqLocked : false,
    lastEditedChannel: raw.lastEditedChannel === 'R' ? 'R' : 'L',
  };
}

function buildCleanSlotForStorage(
  slot: PipelineSlotState,
  eqPresets: EqPreset[],
  fxPresets: FxPreset[]
): PipelineSlotState {
  let result = slot;
  if (slot.eqModified && slot.activeEqPresetId) {
    const eq = eqPresets.find((p) => p.id === slot.activeEqPresetId);
    if (eq) {
      if (eq.targetChannel === 'L') {
        result = {
          ...result,
          preGainDb: slot.preGainLocked ? slot.preGainDb : eq.preGainDb,
          chMode: 'L',
          lastEditedChannel: 'L',
          bandsL: cloneBands(eq.bandsL),
          eqModified: false,
        };
      } else if (eq.targetChannel === 'R') {
        const rBands = cloneBands(eq.bandsR ?? eq.bandsL);
        result = {
          ...result,
          preGainDb: slot.preGainLocked ? slot.preGainDb : eq.preGainDb,
          chMode: 'R',
          lastEditedChannel: 'R',
          bandsR: rBands,
          eqModified: false,
        };
      } else {
        const hasSeparateR = eq.bandsR !== null;
        result = {
          ...result,
          preGainDb: slot.preGainLocked ? slot.preGainDb : eq.preGainDb,
          chMode: hasSeparateR ? 'L' : 'L+R',
          lastEditedChannel: 'L',
          bandsL: cloneBands(eq.bandsL),
          bandsR: cloneBands(eq.bandsR ?? eq.bandsL),
          eqModified: false,
        };
      }
    }
  }
  if (result.fxModified && result.activeFxPresetId) {
    const fx = fxPresets.find((p) => p.id === result.activeFxPresetId);
    if (fx) {
      result = {
        ...result,
        modules: fx.modules.map((m) => ({
          ...m,
          id: `fx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          params: { ...m.params },
        })),
        fxModified: false,
      };
    }
  }
  return result;
}

function loadInitialState(): PersistedState {
  const defaults: PersistedState = {
    eqPresets: STOCK_EQ_PRESETS,
    fxPresets: STOCK_FX_PRESETS,
    slotA: makeInitialSlotA(),
    slotB: makeInitialSlotB(),
    abSlot: 'A',
    dspEnabled: true,
    settings: {
      sampleRateHz: 96000,
      longPressMs: 400,
      persistentNotification: true,
    },
  };

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PersistedState> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;
    const rawLongPress = parsed.settings?.longPressMs;
    const validLongPress: 250 | 400 | 600 =
      rawLongPress === 250 || rawLongPress === 400 || rawLongPress === 600 ? rawLongPress : 400;
    const validSampleRate: 48000 | 96000 =
      parsed.settings?.sampleRateHz === 48000 ? 48000 : 96000;
    const validEqPresets = Array.isArray(parsed.eqPresets)
      ? parsed.eqPresets.filter(
          (p): p is EqPreset =>
            Boolean(p) && typeof p === 'object' && typeof p.name === 'string' && Array.isArray(p.bandsL) && p.bandsL.length > 0
        )
      : defaults.eqPresets;
    const validFxPresets = Array.isArray(parsed.fxPresets)
      ? parsed.fxPresets.filter(
          (p): p is FxPreset =>
            Boolean(p) && typeof p === 'object' && typeof p.name === 'string' && Array.isArray(p.modules)
        )
      : defaults.fxPresets;

    return {
      eqPresets: validEqPresets.length > 0 ? validEqPresets : defaults.eqPresets,
      fxPresets: validFxPresets.length > 0 ? validFxPresets : defaults.fxPresets,
      slotA: migrateSlot(parsed.slotA, defaults.slotA),
      slotB: migrateSlot(parsed.slotB, defaults.slotB),
      abSlot: parsed.abSlot === 'B' ? 'B' : 'A',
      dspEnabled: typeof parsed.dspEnabled === 'boolean' ? parsed.dspEnabled : true,
      settings: {
        sampleRateHz: validSampleRate,
        longPressMs: validLongPress,
        persistentNotification:
          typeof parsed.settings?.persistentNotification === 'boolean'
            ? parsed.settings.persistentNotification
            : true,
      },
    };
  } catch {
    return defaults;
  }
}

export default function App() {
  const initial = useMemo(() => loadInitialState(), []);

  const [activeTab, setActiveTab] = useState<TabId>('eq');
  const [abSlot, setAbSlot] = useState<AbSlot>(initial.abSlot);
  const [dspEnabled, setDspEnabled] = useState<boolean>(initial.dspEnabled);
  const [slotA, setSlotA] = useState<PipelineSlotState>(initial.slotA);
  const [slotB, setSlotB] = useState<PipelineSlotState>(initial.slotB);
  const [eqPresets, setEqPresets] = useState<EqPreset[]>(initial.eqPresets);
  const [fxPresets, setFxPresets] = useState<FxPreset[]>(initial.fxPresets);
  const [settings, setSettings] = useState<AppSettings>(initial.settings);

  const [browserKind, setBrowserKind] = useState<'eq' | 'fx' | null>(null);
  const [monitorSource, setMonitorSource] = useState<{
    type: MonitorSourceType;
    fileName: string | null;
  }>({ type: 'off', fileName: null });
  const [feedbackMsg, setFeedbackMsg] = useState<{ text: string; isError?: boolean } | null>(null);
  const [devModeEnabled, setDevModeEnabled] = useState<boolean>(false);
  const [devInputId, setDevInputId] = useState<string>('');
  const [devOutputId, setDevOutputId] = useState<string>('');
  const [devOutputLabel, setDevOutputLabel] = useState<string | null>(null);
  const [envRefreshTick, setEnvRefreshTick] = useState<number>(0);

  const [envRouteDisplay, setEnvRouteDisplay] = useState<string>(() => {
    const sr = dspEngine.probeEnvironmentSampleRate();
    const isAndroid = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
    return `${isAndroid ? 'Android Audio' : 'System Audio'} ${formatKhz(sr)}`;
  });
  const [shizukuConnected, setShizukuConnected] = useState<boolean>(() =>
    detectShizukuConnected()
  );

  const currentSlot = abSlot === 'A' ? slotA : slotB;
  const setCurrentSlot = (updater: (prev: PipelineSlotState) => PipelineSlotState) => {
    if (abSlot === 'A') {
      setSlotA(updater);
    } else {
      setSlotB(updater);
    }
  };

  const showFeedback = (text: string, isError = false) => {
    setFeedbackMsg({ text, isError });
    window.setTimeout(() => {
      setFeedbackMsg((prev) => (prev?.text === text ? null : prev));
    }, 2600);
  };

  // Detect connected audio output device, sample rate, and Shizuku environment
  useEffect(() => {
    let active = true;
    const refreshEnvironment = async () => {
      const sr = dspEngine.probeEnvironmentSampleRate();
      const isAndroid = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
      let deviceLabel = isAndroid ? 'Android Audio' : 'System Audio';

      if (typeof navigator !== 'undefined' && navigator.mediaDevices?.enumerateDevices) {
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const outputs = devices.filter((d) => d.kind === 'audiooutput');
          const labeled =
            outputs.find((d) => d.deviceId === 'default' && d.label.trim().length > 0) ??
            outputs.find((d) => d.label.trim().length > 0);
          if (labeled) {
            const cleaned = cleanAudioDeviceLabel(labeled.label);
            if (cleaned.length > 0) {
              deviceLabel = cleaned;
            }
          }
        } catch {
          // ignore device enumeration errors
        }
      }

      const isDefaultOut =
        !devOutputId ||
        devOutputId === 'default' ||
        devOutputId === 'audiooutput:default' ||
        devOutputId === 'audioinput:default';
      if (devOutputLabel && !isDefaultOut) {
        deviceLabel = cleanAudioDeviceLabel(devOutputLabel) || deviceLabel;
      }

      if (active) {
        setEnvRouteDisplay(`${deviceLabel} ${formatKhz(sr)}`);
        setShizukuConnected(detectShizukuConnected());
      }
    };

    void refreshEnvironment();
    const mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    const handleDeviceChange = () => {
      void refreshEnvironment();
    };
    mediaDevices?.addEventListener?.('devicechange', handleDeviceChange);
    return () => {
      active = false;
      mediaDevices?.removeEventListener?.('devicechange', handleDeviceChange);
    };
  }, [monitorSource.type, devOutputId, devOutputLabel, envRefreshTick]);

  // Persist committed preset state (never auto-save un-updated preset modifications)
  useEffect(() => {
    try {
      const payload: PersistedState = {
        eqPresets,
        fxPresets,
        slotA: buildCleanSlotForStorage(slotA, eqPresets, fxPresets),
        slotB: buildCleanSlotForStorage(slotB, eqPresets, fxPresets),
        abSlot,
        dspEnabled,
        settings,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage quota errors
    }
  }, [eqPresets, fxPresets, slotA, slotB, abSlot, dspEnabled, settings]);

  // Sync real-time Web Audio DSP engine (including whenever source starts)
  useEffect(() => {
    dspEngine.updateDspState({
      dspEnabled,
      preGainDb: currentSlot.preGainDb,
      chMode: currentSlot.chMode,
      bandsL: currentSlot.bandsL,
      bandsR: currentSlot.bandsR,
      modules: currentSlot.modules,
    });
  }, [
    dspEnabled,
    currentSlot.preGainDb,
    currentSlot.chMode,
    currentSlot.bandsL,
    currentSlot.bandsR,
    currentSlot.modules,
    monitorSource.type,
    monitorSource.fileName,
  ]);

  // EQ handlers
  const handleUpdateBand = (index: number, patch: Partial<EqBand>) => {
    setCurrentSlot((prev) => {
      if (prev.eqLocked) return prev;
      if (prev.chMode === 'L+R') {
        const refBands = prev.lastEditedChannel === 'R' ? prev.bandsR : prev.bandsL;
        const targetVal = { ...refBands[index], ...patch };
        const nextL = prev.bandsL.map((b, i) => (i === index ? { ...targetVal } : b));
        const nextR = prev.bandsR.map((b, i) => (i === index ? { ...targetVal } : b));
        return {
          ...prev,
          bandsL: nextL,
          bandsR: nextR,
          eqModified: true,
        };
      } else if (prev.chMode === 'L') {
        const nextL = prev.bandsL.map((b, i) => (i === index ? { ...b, ...patch } : b));
        return {
          ...prev,
          bandsL: nextL,
          lastEditedChannel: 'L',
          eqModified: true,
        };
      } else {
        const nextR = prev.bandsR.map((b, i) => (i === index ? { ...b, ...patch } : b));
        return {
          ...prev,
          bandsR: nextR,
          lastEditedChannel: 'R',
          eqModified: true,
        };
      }
    });
  };

  const handleChangeChannelMode = (mode: ChannelMode) => {
    setCurrentSlot((prev) => ({
      ...prev,
      chMode: mode,
      lastEditedChannel: mode === 'L' ? 'L' : mode === 'R' ? 'R' : prev.lastEditedChannel,
    }));
  };

  const handleApplyEqPreset = (id: string) => {
    const preset = eqPresets.find((p) => p.id === id);
    if (!preset) return;
    const now = Date.now();
    setEqPresets((prev) =>
      prev.map((p) => (p.id === id ? { ...p, lastUsedEpochMs: now } : p))
    );
    setCurrentSlot((prev) => {
      if (preset.targetChannel === 'L') {
        return {
          ...prev,
          preGainDb: prev.preGainLocked ? prev.preGainDb : preset.preGainDb,
          chMode: 'L',
          lastEditedChannel: 'L',
          bandsL: cloneBands(preset.bandsL),
          selectedBandIndex: Math.min(prev.selectedBandIndex, Math.max(0, preset.bandsL.length - 1)),
          activeEqPresetId: preset.id,
          activeEqPresetName: preset.name,
          eqModified: false,
        };
      }
      if (preset.targetChannel === 'R') {
        const rBands = cloneBands(preset.bandsR ?? preset.bandsL);
        return {
          ...prev,
          preGainDb: prev.preGainLocked ? prev.preGainDb : preset.preGainDb,
          chMode: 'R',
          lastEditedChannel: 'R',
          bandsR: rBands,
          selectedBandIndex: Math.min(prev.selectedBandIndex, Math.max(0, rBands.length - 1)),
          activeEqPresetId: preset.id,
          activeEqPresetName: preset.name,
          eqModified: false,
        };
      }
      const hasSeparateR = preset.bandsR !== null;
      return {
        ...prev,
        preGainDb: prev.preGainLocked ? prev.preGainDb : preset.preGainDb,
        chMode: hasSeparateR ? 'L' : 'L+R',
        lastEditedChannel: 'L',
        bandsL: cloneBands(preset.bandsL),
        bandsR: cloneBands(preset.bandsR ?? preset.bandsL),
        selectedBandIndex: Math.min(prev.selectedBandIndex, Math.max(0, preset.bandsL.length - 1)),
        activeEqPresetId: preset.id,
        activeEqPresetName: preset.name,
        eqModified: false,
      };
    });
    setBrowserKind(null);
  };

  const handleUpdateEqPreset = () => {
    if (!currentSlot.activeEqPresetId) return;
    const target = eqPresets.find((p) => p.id === currentSlot.activeEqPresetId);
    if (!target) return;

    const now = Date.now();
    const hasSeparateLR = bandsDiffer(currentSlot.bandsL, currentSlot.bandsR);
    let nextTargetChannel = target.targetChannel ?? 'L+R';
    let nextBandsL = cloneBands(currentSlot.bandsL);
    let nextBandsR: EqBand[] | null = null;

    if (target.targetChannel === 'L' && currentSlot.chMode === 'L') {
      nextTargetChannel = 'L';
      nextBandsL = cloneBands(currentSlot.bandsL);
      nextBandsR = null;
    } else if (target.targetChannel === 'R' && currentSlot.chMode === 'R') {
      nextTargetChannel = 'R';
      nextBandsL = cloneBands(currentSlot.bandsR);
      nextBandsR = cloneBands(currentSlot.bandsR);
    } else if (hasSeparateLR) {
      nextTargetChannel = 'L/R';
      nextBandsL = cloneBands(currentSlot.bandsL);
      nextBandsR = cloneBands(currentSlot.bandsR);
    } else {
      nextTargetChannel = 'L+R';
      nextBandsL = cloneBands(currentSlot.bandsL);
      nextBandsR = null;
    }

    setEqPresets((prev) =>
      prev.map((p) =>
        p.id === target.id
          ? {
              ...p,
              preGainDb: currentSlot.preGainDb,
              targetChannel: nextTargetChannel,
              bandsL: nextBandsL,
              bandsR: nextBandsR,
              lastUsedEpochMs: now,
            }
          : p
      )
    );
    setCurrentSlot((prev) => ({ ...prev, eqModified: false }));
    showFeedback(`EQプリセット「${target.name}」を更新しました`);
  };

  // FX Pipeline handlers
  const handleApplyFxPreset = (id: string) => {
    const preset = fxPresets.find((p) => p.id === id);
    if (!preset) return;
    const now = Date.now();
    setFxPresets((prev) =>
      prev.map((p) => (p.id === id ? { ...p, lastUsedEpochMs: now } : p))
    );
    setCurrentSlot((prev) => ({
      ...prev,
      modules: preset.modules.map((m) => ({
        ...m,
        id: `fx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        params: { ...m.params },
      })),
      activeFxPresetId: preset.id,
      activeFxPresetName: preset.name,
      fxModified: false,
    }));
    setBrowserKind(null);
  };

  const handleUpdateFxPreset = () => {
    if (!currentSlot.activeFxPresetId) return;
    const target = fxPresets.find((p) => p.id === currentSlot.activeFxPresetId);
    if (!target) return;

    const now = Date.now();
    const clonedModules = currentSlot.modules.map((m) => ({
      ...m,
      params: { ...m.params },
    }));

    setFxPresets((prev) =>
      prev.map((p) =>
        p.id === target.id
          ? {
              ...p,
              modules: clonedModules,
              lastUsedEpochMs: now,
            }
          : p
      )
    );
    setCurrentSlot((prev) => ({ ...prev, fxModified: false }));
    showFeedback(`FXプリセット「${target.name}」を更新しました`);
  };

  const handleAddFxModule = (type: string) => {
    setCurrentSlot((prev) => {
      if (prev.modules.some((m) => m.type === type)) return prev;
      const newMod = createFxModuleFromType(type);
      return {
        ...prev,
        modules: [...prev.modules, newMod],
        fxModified: true,
      };
    });
  };

  // Preset Browser actions
  const handleSaveCustomPreset = (name: string) => {
    const now = Date.now();
    if (browserKind === 'eq') {
      const isSingleL = currentSlot.chMode === 'L';
      const isSingleR = currentSlot.chMode === 'R';
      const newEq: EqPreset = {
        id: `eq_custom_${now}`,
        name,
        category: 'Custom',
        isFavorite: false,
        lastUsedEpochMs: now,
        preGainDb: currentSlot.preGainDb,
        targetChannel: isSingleL ? 'L' : isSingleR ? 'R' : 'L+R',
        bandsL: cloneBands(isSingleR ? currentSlot.bandsR : currentSlot.bandsL),
        bandsR: isSingleR ? cloneBands(currentSlot.bandsR) : null,
      };
      setEqPresets((prev) => [newEq, ...prev]);
      setCurrentSlot((prev) => ({
        ...prev,
        activeEqPresetId: newEq.id,
        activeEqPresetName: newEq.name,
        eqModified: false,
      }));
      showFeedback(`EQプリセット「${name}」を保存しました`);
    } else if (browserKind === 'fx') {
      const newFx: FxPreset = {
        id: `fx_custom_${now}`,
        name,
        category: 'Custom',
        isFavorite: false,
        lastUsedEpochMs: now,
        modules: currentSlot.modules.map((m) => ({ ...m, params: { ...m.params } })),
      };
      setFxPresets((prev) => [newFx, ...prev]);
      setCurrentSlot((prev) => ({
        ...prev,
        activeFxPresetId: newFx.id,
        activeFxPresetName: newFx.name,
        fxModified: false,
      }));
      showFeedback(`FXプリセット「${name}」を保存しました`);
    }
  };

  const handleDeletePreset = (id: string) => {
    if (browserKind === 'eq') {
      const target = eqPresets.find((p) => p.id === id);
      setEqPresets((prev) => prev.filter((p) => p.id !== id));
      setSlotA((prev) =>
        prev.activeEqPresetId === id
          ? { ...prev, activeEqPresetId: null, eqModified: true }
          : prev
      );
      setSlotB((prev) =>
        prev.activeEqPresetId === id
          ? { ...prev, activeEqPresetId: null, eqModified: true }
          : prev
      );
      if (target) showFeedback(`「${target.name}」を削除しました`);
    } else if (browserKind === 'fx') {
      const target = fxPresets.find((p) => p.id === id);
      setFxPresets((prev) => prev.filter((p) => p.id !== id));
      setSlotA((prev) =>
        prev.activeFxPresetId === id
          ? { ...prev, activeFxPresetId: null, fxModified: true }
          : prev
      );
      setSlotB((prev) =>
        prev.activeFxPresetId === id
          ? { ...prev, activeFxPresetId: null, fxModified: true }
          : prev
      );
      if (target) showFeedback(`「${target.name}」を削除しました`);
    }
  };

  const handleExportAllBundle = () => {
    const content = serializeBundleToTxt(eqPresets, fxPresets);
    const dateStr = new Date().toISOString().slice(0, 10);
    downloadTextFile(`dsp_backup_${dateStr}.txt`, content);
    showFeedback('全EQ・FXプリセットを.txtで書き出しました');
  };

  const handleExportKindAll = () => {
    const dateStr = new Date().toISOString().slice(0, 10);
    if (browserKind === 'eq') {
      const content = serializeBundleToTxt(eqPresets, []);
      downloadTextFile(`eq_presets_${dateStr}.txt`, content);
      showFeedback(`EQプリセット ${eqPresets.length}件を.txtで書き出しました`);
    } else if (browserKind === 'fx') {
      const content = serializeBundleToTxt([], fxPresets);
      downloadTextFile(`fx_presets_${dateStr}.txt`, content);
      showFeedback(`FXプリセット ${fxPresets.length}件を.txtで書き出しました`);
    }
  };

  const handleDownloadSingle = (id: string) => {
    if (browserKind === 'eq') {
      const target = eqPresets.find((p) => p.id === id);
      if (target) {
        downloadTextFile(`${target.name}.txt`, serializeEqPresetToTxt(target));
        showFeedback(`「${target.name}.txt」を保存しました`);
      }
    } else if (browserKind === 'fx') {
      const target = fxPresets.find((p) => p.id === id);
      if (target) {
        downloadTextFile(`${target.name}.txt`, serializeFxPresetToTxt(target));
        showFeedback(`「${target.name}.txt」を保存しました`);
      }
    }
  };

  const handleImportTxt = async (file: File) => {
    try {
      const text = await file.text();
      const imported = parseImportedPresetTxt(text, file.name);
      const eqCount = imported.eqPresets.length;
      const fxCount = imported.fxPresets.length;
      if (eqCount === 0 && fxCount === 0) {
        showFeedback('インポート可能なプリセットが見つかりませんでした', true);
        return;
      }

      if (eqCount > 0) {
        setEqPresets((prev) => {
          const existingIds = new Set(prev.map((p) => p.id));
          const unique = imported.eqPresets.map((p) =>
            existingIds.has(p.id)
              ? { ...p, id: `${p.id}_${Math.random().toString(36).slice(2, 6)}` }
              : p
          );
          return [...unique, ...prev];
        });
      }
      if (fxCount > 0) {
        setFxPresets((prev) => {
          const existingIds = new Set(prev.map((p) => p.id));
          const unique = imported.fxPresets.map((p) =>
            existingIds.has(p.id)
              ? { ...p, id: `${p.id}_${Math.random().toString(36).slice(2, 6)}` }
              : p
          );
          return [...unique, ...prev];
        });
      }

      showFeedback(`EQ ${eqCount}件 / FX ${fxCount}件をインポートしました`);
    } catch {
      showFeedback('テキストプリセットの解析に失敗しました。形式を確認してください', true);
    }
  };

  const handleSelectMonitorSource = (source: MonitorSourceType, file?: File) => {
    if (source === 'off') {
      dspEngine.stopSource();
    } else if (source === 'pink_noise') {
      dspEngine.startPinkNoise();
    } else if (source === 'warm_chord') {
      dspEngine.startWarmChord();
    } else if (source === 'custom_file' && file) {
      dspEngine.loadAudioFile(file);
    }
    setMonitorSource(dspEngine.getSource());
  };

  const handleToggleDevMode = () => {
    setDevModeEnabled((prev) => {
      const next = !prev;
      if (!next && monitorSource.type === 'virtual_cable') {
        dspEngine.stopSource();
        setMonitorSource(dspEngine.getSource());
      }
      return next;
    });
  };

  const handleChangeDevOutputDevice = async (
    deviceId: string,
    label: string,
    kind: AudioEndpointKind
  ): Promise<{ ok: boolean; resolvedLabel?: string; effectiveDeviceId?: string; error?: string }> => {
    const res = await dspEngine.setOutputDevice(deviceId, kind, label);
    if (res.ok) {
      const display = res.resolvedLabel ?? label;
      setDevOutputLabel(deviceId === 'default' || !deviceId ? null : display);
    }
    return res;
  };

  const handleStartVirtualInput = async (
    deviceId: string,
    label: string,
    kind: AudioEndpointKind
  ): Promise<{ ok: boolean; label?: string; error?: string }> => {
    const res = await dspEngine.startVirtualCableInput(deviceId, label, kind);
    if (res.ok) {
      dspEngine.updateDspState({
        dspEnabled,
        preGainDb: currentSlot.preGainDb,
        chMode: currentSlot.chMode,
        bandsL: currentSlot.bandsL,
        bandsR: currentSlot.bandsR,
        modules: currentSlot.modules,
      });
      setMonitorSource(dspEngine.getSource());
      setEnvRefreshTick((t) => t + 1);
    }
    return res;
  };

  const handleRefreshEnvDevices = useCallback(() => {
    setEnvRefreshTick((t) => t + 1);
  }, []);

  const handleRestartEngine = () => {
    dspEngine.restartEngine();
    dspEngine.updateDspState({
      dspEnabled,
      preGainDb: currentSlot.preGainDb,
      chMode: currentSlot.chMode,
      bandsL: currentSlot.bandsL,
      bandsR: currentSlot.bandsR,
      modules: currentSlot.modules,
    });
    setMonitorSource(dspEngine.getSource());
  };

  return (
    <div className="h-full min-h-0 supports-[height:100dvh]:h-[100dvh] w-full bg-[#111317] text-[#F2F4F7] flex justify-center overflow-hidden">
      <div className="w-full max-w-[1040px] h-full flex flex-col bg-[#111317] lg:border-x lg:border-[#232730]">
        {/* Persistent Top Header (Read-Only Environment Status + A/B & DSP Master) */}
        <header className="h-12 px-3.5 bg-[#16191E] border-b border-[#232730] flex items-center justify-between gap-2 shrink-0">
          {/* Left: Environment Audio Route & Shizuku Link Status (Non-tappable) */}
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex items-center gap-2 min-w-0 py-1.5 select-none">
              <span
                className={`w-1.5 h-1.5 shrink-0 ${
                  dspEnabled ? 'bg-[#4FA3C7]' : 'bg-[#636B78]'
                }`}
              />
              <span className="text-[12px] font-tnum font-medium text-[#F2F4F7] truncate">
                {envRouteDisplay}
              </span>
            </div>

            <div
              className={`h-7 px-2 rounded-[4px] border text-[11px] font-tnum flex items-center whitespace-nowrap shrink-0 select-none ${
                shizukuConnected
                  ? 'bg-[#1A313D] border-[#4FA3C7] text-[#4FA3C7]'
                  : 'bg-[#2B2316] border-[#C99E52] text-[#C99E52]'
              }`}
            >
              {shizukuConnected ? 'Shizuku 連携済' : 'Shizuku 未連携'}
            </div>
          </div>

          {/* Right: A/B toggle button + DSP ON master bypass toggle */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setAbSlot((prev) => (prev === 'A' ? 'B' : 'A'))}
              className="h-8 px-2.5 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[12px] font-tnum flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
            >
              <span className={abSlot === 'A' ? 'text-[#4FA3C7] font-semibold' : 'text-[#636B78]'}>
                A
              </span>
              <span className="text-[#636B78]">/</span>
              <span className={abSlot === 'B' ? 'text-[#4FA3C7] font-semibold' : 'text-[#636B78]'}>
                B
              </span>
            </button>

            <button
              type="button"
              onClick={() => setDspEnabled((v) => !v)}
              className={`h-8 px-2.5 rounded-[4px] border text-[12px] font-tnum font-medium whitespace-nowrap shrink-0 transition-colors ${
                dspEnabled
                  ? 'bg-[#1A313D] border-[#4FA3C7] text-[#F2F4F7]'
                  : 'bg-[#1C2027] border-[#232730] text-[#636B78]'
              }`}
            >
              {dspEnabled ? 'DSP ON' : 'BYPASS'}
            </button>
          </div>
        </header>

        {/* Feedback Toast Banner */}
        {feedbackMsg && (
          <div
            className={`px-3.5 py-2 border-b text-[12px] shrink-0 ${
              feedbackMsg.isError
                ? 'bg-[#2B2316] border-[#C99E52] text-[#C99E52]'
                : 'bg-[#1A313D] border-[#4FA3C7] text-[#F2F4F7]'
            }`}
          >
            {feedbackMsg.text}
          </div>
        )}

        {/* Main Screen Content */}
        <main className="flex-1 min-h-0 p-3 overflow-hidden">
          {activeTab === 'eq' && (
            <EqScreen
              activePresetId={currentSlot.activeEqPresetId}
              activePresetName={currentSlot.activeEqPresetName}
              eqPresetCount={eqPresets.length}
              isModified={currentSlot.eqModified}
              preGainDb={currentSlot.preGainDb}
              preGainLocked={currentSlot.preGainLocked}
              eqLocked={currentSlot.eqLocked}
              chMode={currentSlot.chMode}
              lastEditedChannel={currentSlot.lastEditedChannel}
              bandsL={currentSlot.bandsL}
              bandsR={currentSlot.bandsR}
              selectedBandIndex={currentSlot.selectedBandIndex}
              sampleRateHz={settings.sampleRateHz}
              longPressMs={settings.longPressMs}
              isMonitoring={monitorSource.type !== 'off'}
              onOpenPresetBrowser={() => setBrowserKind('eq')}
              onUpdatePreset={handleUpdateEqPreset}
              onSelectBand={(idx) =>
                setCurrentSlot((prev) => ({ ...prev, selectedBandIndex: idx }))
              }
              onUpdateBand={handleUpdateBand}
              onChangePreGain={(nextDb) =>
                setCurrentSlot((prev) => ({
                  ...prev,
                  preGainDb: nextDb,
                  eqModified: true,
                }))
              }
              onTogglePreGainLock={() =>
                setCurrentSlot((prev) => ({
                  ...prev,
                  preGainLocked: !prev.preGainLocked,
                }))
              }
              onToggleEqLock={() =>
                setCurrentSlot((prev) => ({
                  ...prev,
                  eqLocked: !prev.eqLocked,
                }))
              }
              onChangeChannelMode={handleChangeChannelMode}
            />
          )}

          {activeTab === 'fx_view' && (
            <FxPipelineScreen
              activePresetId={currentSlot.activeFxPresetId}
              activePresetName={currentSlot.activeFxPresetName}
              fxPresetCount={fxPresets.length}
              isModified={currentSlot.fxModified}
              modules={currentSlot.modules}
              longPressMs={settings.longPressMs}
              isMonitoring={monitorSource.type !== 'off'}
              onOpenPresetBrowser={() => setBrowserKind('fx')}
              onUpdatePreset={handleUpdateFxPreset}
              onOpenLibrary={() => setActiveTab('fx_pick')}
              onToggleAllExpand={() =>
                setCurrentSlot((prev) => {
                  const anyExpanded = prev.modules.some((m) => m.expanded);
                  return {
                    ...prev,
                    modules: prev.modules.map((m) => ({ ...m, expanded: !anyExpanded })),
                  };
                })
              }
              onToggleExpand={(id) =>
                setCurrentSlot((prev) => ({
                  ...prev,
                  modules: prev.modules.map((m) =>
                    m.id === id ? { ...m, expanded: !m.expanded } : m
                  ),
                }))
              }
              onToggleLock={(id) =>
                setCurrentSlot((prev) => ({
                  ...prev,
                  modules: prev.modules.map((m) =>
                    m.id === id ? { ...m, locked: !m.locked } : m
                  ),
                }))
              }
              onToggleEnabled={(id) =>
                setCurrentSlot((prev) => ({
                  ...prev,
                  modules: prev.modules.map((m) =>
                    m.id === id ? { ...m, enabled: !m.enabled } : m
                  ),
                  fxModified: true,
                }))
              }
              onDeleteModule={(id) =>
                setCurrentSlot((prev) => ({
                  ...prev,
                  modules: prev.modules.filter((m) => m.id !== id),
                  fxModified: true,
                }))
              }
              onReorderModules={(fromIdx, toIdx) =>
                setCurrentSlot((prev) => {
                  const next = [...prev.modules];
                  const [moved] = next.splice(fromIdx, 1);
                  next.splice(toIdx, 0, moved);
                  return { ...prev, modules: next, fxModified: true };
                })
              }
              onUpdateParam={(id, key, value) =>
                setCurrentSlot((prev) => ({
                  ...prev,
                  modules: prev.modules.map((m) =>
                    m.id === id && !m.locked
                      ? { ...m, params: { ...m.params, [key]: value } }
                      : m
                  ),
                  fxModified: true,
                }))
              }
            />
          )}

          {activeTab === 'fx_pick' && (
            <FxLibraryScreen
              addedModuleTypes={currentSlot.modules.map((m) => m.type)}
              onAddModule={handleAddFxModule}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsScreen
              settings={settings}
              dspEnabled={dspEnabled}
              shizukuConnected={shizukuConnected}
              envRouteLabel={envRouteDisplay}
              monitorSource={monitorSource}
              devModeEnabled={devModeEnabled}
              devInputId={devInputId}
              devOutputId={devOutputId}
              onUpdateSettings={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
              onExportAll={handleExportAllBundle}
              onImportTxt={handleImportTxt}
              onRestartEngine={handleRestartEngine}
              onSelectMonitorSource={handleSelectMonitorSource}
              onToggleDevMode={handleToggleDevMode}
              onChangeDevInputId={setDevInputId}
              onSyncDevOutputId={setDevOutputId}
              onChangeDevOutputDevice={handleChangeDevOutputDevice}
              onStartVirtualInput={handleStartVirtualInput}
              onRefreshEnvDevices={handleRefreshEnvDevices}
            />
          )}
        </main>

        {/* Bottom Navigation (4 Tabs: EQ, FX, Select, Option) */}
        <nav className="h-14 bg-[#16191E] border-t border-[#232730] grid grid-cols-4 shrink-0">
          {(
            [
              { id: 'eq', label: 'EQ', Icon: Sliders },
              { id: 'fx_view', label: 'FX', Icon: Layers },
              { id: 'fx_pick', label: 'Select', Icon: PlusCircle },
              { id: 'settings', label: 'Option', Icon: SettingsIcon },
            ] as const
          ).map(({ id, label, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`flex flex-col items-center justify-center gap-0.5 transition-colors ${
                  active
                    ? 'bg-[#1C2027] text-[#4FA3C7]'
                    : 'text-[#A1A8B3] hover:text-[#F2F4F7]'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span className="text-[11px] font-medium whitespace-nowrap">{label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* Preset Browser Bottom Sheet (EQ & FX with switcher & .txt I/O) */}
      <PresetBrowserSheet
        open={browserKind !== null}
        kind={browserKind ?? 'eq'}
        eqPresets={eqPresets}
        fxPresets={fxPresets}
        activeEqPresetId={currentSlot.activeEqPresetId}
        activeFxPresetId={currentSlot.activeFxPresetId}
        onSwitchKind={(nextKind) => setBrowserKind(nextKind)}
        onClose={() => setBrowserKind(null)}
        onApplyPreset={(id) => {
          if (browserKind === 'eq') handleApplyEqPreset(id);
          else if (browserKind === 'fx') handleApplyFxPreset(id);
        }}
        onToggleFavorite={(id) => {
          if (browserKind === 'eq') {
            setEqPresets((prev) =>
              prev.map((p) => (p.id === id ? { ...p, isFavorite: !p.isFavorite } : p))
            );
          } else if (browserKind === 'fx') {
            setFxPresets((prev) =>
              prev.map((p) => (p.id === id ? { ...p, isFavorite: !p.isFavorite } : p))
            );
          }
        }}
        onDownloadSingle={handleDownloadSingle}
        onDeletePreset={handleDeletePreset}
        onSaveCustom={handleSaveCustomPreset}
        onExportAll={handleExportKindAll}
        onImportTxt={handleImportTxt}
      />
    </div>
  );
}
