import React, { useEffect, useRef, useState } from 'react';
import { Lock, Unlock } from 'lucide-react';
import type { ChannelMode, EqBand } from '../types/dsp';
import {
  clamp,
  formatDb,
  formatFreq,
  formatFreqCompact,
  MAX_FREQ_HZ,
  MAX_GAIN_DB,
  MAX_PREGAIN_DB,
  MAX_Q,
  MIN_FREQ_HZ,
  MIN_GAIN_DB,
  MIN_PREGAIN_DB,
  MIN_Q,
} from '../audio/biquadMath';
import { EqGraphCanvas } from './EqGraphCanvas';
import { HoldAdjustRow } from './HoldAdjustRow';

interface EqScreenProps {
  activePresetId: string | null;
  activePresetName: string;
  eqPresetCount: number;
  isModified: boolean;
  preGainDb: number;
  preGainLocked: boolean;
  eqLocked: boolean;
  chMode: ChannelMode;
  lastEditedChannel: 'L' | 'R';
  bandsL: EqBand[];
  bandsR: EqBand[];
  selectedBandIndex: number;
  sampleRateHz: number;
  longPressMs: number;
  isMonitoring: boolean;
  onOpenPresetBrowser: () => void;
  onUpdatePreset: () => void;
  onSelectBand: (index: number) => void;
  onUpdateBand: (index: number, patch: Partial<EqBand>) => void;
  onChangePreGain: (nextDb: number) => void;
  onTogglePreGainLock: () => void;
  onToggleEqLock: () => void;
  onChangeChannelMode: (mode: ChannelMode) => void;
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

export const EqScreen: React.FC<EqScreenProps> = ({
  activePresetId,
  activePresetName,
  eqPresetCount,
  isModified,
  preGainDb,
  preGainLocked,
  eqLocked,
  chMode,
  lastEditedChannel,
  bandsL,
  bandsR,
  selectedBandIndex,
  sampleRateHz,
  longPressMs,
  isMonitoring,
  onOpenPresetBrowser,
  onUpdatePreset,
  onSelectBand,
  onUpdateBand,
  onChangePreGain,
  onTogglePreGainLock,
  onToggleEqLock,
  onChangeChannelMode,
}) => {
  const lrDiffer = bandsDiffer(bandsL, bandsR);

  const activeBands =
    chMode === 'R'
      ? bandsR
      : chMode === 'L'
      ? bandsL
      : lastEditedChannel === 'R'
      ? bandsR
      : bandsL;

  const oppositeBands =
    chMode === 'L'
      ? bandsR
      : chMode === 'R'
      ? bandsL
      : lrDiffer
      ? lastEditedChannel === 'R'
        ? bandsL
        : bandsR
      : null;

  const safeIndex = clamp(selectedBandIndex, 0, Math.max(0, activeBands.length - 1));
  const selectedBand = activeBands[safeIndex] ?? activeBands[0];

  const [preHolding, setPreHolding] = useState(false);
  const [preDialogOpen, setPreDialogOpen] = useState(false);
  const [preDraft, setPreDraft] = useState('');
  const preTimerRef = useRef<number | null>(null);
  const preStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    return () => {
      if (preTimerRef.current !== null) window.clearTimeout(preTimerRef.current);
    };
  }, []);

  const clearPreTimer = () => {
    if (preTimerRef.current !== null) {
      window.clearTimeout(preTimerRef.current);
      preTimerRef.current = null;
    }
    setPreHolding(false);
  };

  const handlePrePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (preGainLocked || (e.button !== 0 && e.pointerType === 'mouse')) return;
    preStartRef.current = { x: e.clientX, y: e.clientY };
    setPreHolding(true);
    preTimerRef.current = window.setTimeout(() => {
      preTimerRef.current = null;
      setPreHolding(false);
      setPreDraft(preGainDb.toFixed(1));
      setPreDialogOpen(true);
    }, longPressMs);
  };

  const handlePrePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!preStartRef.current || preTimerRef.current === null) return;
    if (Math.hypot(e.clientX - preStartRef.current.x, e.clientY - preStartRef.current.y) > 12) {
      clearPreTimer();
      preStartRef.current = null;
    }
  };

  const handlePrePointerUp = () => {
    clearPreTimer();
    preStartRef.current = null;
  };

  const commitPreDraft = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseFloat(preDraft);
    if (!Number.isNaN(parsed)) {
      onChangePreGain(Number(clamp(parsed, MIN_PREGAIN_DB, MAX_PREGAIN_DB).toFixed(1)));
    }
    setPreDialogOpen(false);
  };

  const canUpdate = isModified && activePresetId !== null;

  return (
    <div className="flex flex-col gap-2.5 h-full min-h-0">
      {/* 2. 1-Row Preset Bar with explicit 更新 button */}
      <div className="h-10 px-3 bg-[#16191E] rounded-[6px] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span className="text-[13px] font-medium text-[#F2F4F7] truncate">
            {activePresetName}
          </span>
          {isModified && (
            <span className="text-[12px] text-[#C99E52] whitespace-nowrap shrink-0">
              Modified
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {canUpdate && (
            <button
              type="button"
              onClick={onUpdatePreset}
              className="h-7 px-2.5 rounded-[4px] bg-[#2B2316] border border-[#C99E52] text-[12px] font-medium text-[#C99E52] hover:bg-[#382E1E] whitespace-nowrap shrink-0 transition-colors"
            >
              更新
            </button>
          )}
          <button
            type="button"
            onClick={onOpenPresetBrowser}
            className="h-7 px-2.5 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[12px] font-medium text-[#4FA3C7] whitespace-nowrap shrink-0 transition-colors"
          >
            一覧 ({eqPresetCount})
          </button>
        </div>
      </div>

      {/* 3. 20 Hz – 20 kHz Logarithmic EQ Graph */}
      <EqGraphCanvas
        bands={activeBands}
        oppositeBands={oppositeBands}
        chMode={chMode}
        preGainDb={preGainDb}
        selectedBandIndex={safeIndex}
        sampleRateHz={sampleRateHz}
        isMonitoring={isMonitoring}
        onSelectBand={onSelectBand}
      />

      {/* 4. Pre-Gain, EQ Lock & Channel Mode Bar */}
      <div className="flex items-center justify-between gap-1.5 shrink-0 flex-wrap sm:flex-nowrap">
        <div className="flex items-center gap-1.5 min-w-0">
          <div
            onPointerDown={handlePrePointerDown}
            onPointerMove={handlePrePointerMove}
            onPointerUp={handlePrePointerUp}
            onPointerCancel={handlePrePointerUp}
            onContextMenu={(e) => e.preventDefault()}
            title={preGainLocked ? 'PRE-GAINはロック中' : '長押しでPRE-GAIN数値を入力'}
            className={`relative h-9 px-2.5 rounded-[4px] flex items-center gap-1.5 select-none overflow-hidden transition-colors ${
              preGainLocked
                ? 'bg-[#0D0F12] cursor-not-allowed'
                : preHolding
                ? 'bg-[#1A313D] cursor-pointer'
                : 'bg-[#0D0F12] hover:bg-[#1C2027] cursor-pointer'
            }`}
          >
            <span className="text-[11px] text-[#636B78] whitespace-nowrap">PRE</span>
            <span className="text-[13px] font-tnum text-[#F2F4F7] whitespace-nowrap">
              {formatDb(preGainDb)}
            </span>
            <div
              className="absolute bottom-0 left-0 h-[2px] bg-[#4FA3C7]"
              style={{
                width: preHolding ? '100%' : '0%',
                transition: preHolding ? `width ${longPressMs}ms linear` : 'width 80ms linear',
              }}
            />
          </div>

          <button
            type="button"
            onClick={onTogglePreGainLock}
            className={`h-9 px-2 rounded-[4px] text-[11px] font-tnum flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
              preGainLocked
                ? 'bg-[#2B2316] border border-[#C99E52] text-[#C99E52]'
                : 'bg-[#1C2027] text-[#A1A8B3] hover:text-[#F2F4F7]'
            }`}
          >
            {preGainLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
            <span>{preGainLocked ? 'PRE LOCK' : 'PRE'}</span>
          </button>

          <button
            type="button"
            onClick={onToggleEqLock}
            className={`h-9 px-2 rounded-[4px] text-[11px] font-tnum flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
              eqLocked
                ? 'bg-[#2B2316] border border-[#C99E52] text-[#C99E52]'
                : 'bg-[#1C2027] text-[#A1A8B3] hover:text-[#F2F4F7]'
            }`}
          >
            {eqLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
            <span>{eqLocked ? 'EQ LOCK' : 'EQ'}</span>
          </button>
        </div>

        {/* L+R / L / R Segmented Switch */}
        <div className="flex items-center bg-[#0D0F12] rounded-[4px] p-0.5 shrink-0">
          {(['L+R', 'L', 'R'] as ChannelMode[]).map((mode) => {
            const active = chMode === mode;
            return (
              <button
                key={mode}
                type="button"
                onClick={() => onChangeChannelMode(mode)}
                className={`h-8 px-2.5 sm:px-3 rounded-[4px] text-[12px] font-tnum whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'bg-[#1C2027] text-[#4FA3C7]'
                    : 'text-[#A1A8B3] hover:text-[#F2F4F7]'
                }`}
              >
                {mode}
              </button>
            );
          })}
        </div>
      </div>

      {/* 5. Lower Split (0.88fr : 1.42fr, Strict Equal Height with min-h-0) */}
      <div className="grid grid-cols-[0.88fr_1.42fr] gap-2.5 flex-1 min-h-0">
        {/* Left Column: Band List */}
        <div className="h-full min-h-0 bg-[#16191E] rounded-[6px] overflow-y-auto flex flex-col divide-y divide-[#232730]/60">
          {activeBands.map((band, idx) => {
            const selected = idx === safeIndex;
            return (
              <button
                key={band.id}
                type="button"
                onClick={() => onSelectBand(idx)}
                className={`w-full min-h-[36px] px-2.5 py-1 flex items-center justify-between gap-1.5 text-left shrink-0 transition-colors ${
                  selected
                    ? 'bg-[#1A313D] border-l-2 border-l-[#4FA3C7]'
                    : 'hover:bg-[#1C2027]'
                }`}
              >
                <span className="text-[12px] font-tnum text-[#F2F4F7] whitespace-nowrap">
                  {formatFreqCompact(band.freqHz)}
                </span>
                <span
                  className={`text-[12px] font-tnum whitespace-nowrap ${
                    Math.abs(band.gainDb) < 0.05
                      ? 'text-[#636B78]'
                      : band.gainDb > 0
                      ? 'text-[#4FA3C7]'
                      : 'text-[#A1A8B3]'
                  }`}
                >
                  {formatDb(band.gainDb, false)}
                </span>
              </button>
            );
          })}
        </div>

        {/* Right Column: 3 Evenly Spaced Long-Press-Only Parameter Rows */}
        <div className="h-full min-h-0 grid grid-rows-3 gap-2">
          {selectedBand && (
            <>
              <HoldAdjustRow
                label="中心周波数"
                displayValue={formatFreq(selectedBand.freqHz)}
                rawValue={selectedBand.freqHz}
                min={MIN_FREQ_HZ}
                max={MAX_FREQ_HZ}
                unitLabel="Hz"
                longPressMs={longPressMs}
                locked={eqLocked}
                decimals={0}
                onChange={(freqHz) => onUpdateBand(safeIndex, { freqHz })}
              />
              <HoldAdjustRow
                label="ゲイン"
                displayValue={formatDb(selectedBand.gainDb)}
                rawValue={selectedBand.gainDb}
                min={MIN_GAIN_DB}
                max={MAX_GAIN_DB}
                unitLabel="dB"
                longPressMs={longPressMs}
                locked={eqLocked}
                decimals={1}
                onChange={(gainDb) => onUpdateBand(safeIndex, { gainDb })}
              />
              <HoldAdjustRow
                label="Q値"
                displayValue={selectedBand.q.toFixed(2)}
                rawValue={selectedBand.q}
                min={MIN_Q}
                max={MAX_Q}
                unitLabel="Q"
                longPressMs={longPressMs}
                locked={eqLocked}
                decimals={2}
                onChange={(q) => onUpdateBand(safeIndex, { q })}
              />
            </>
          )}
        </div>
      </div>

      {/* PRE-GAIN Direct Numeric Input Dialog */}
      {preDialogOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4"
          onClick={() => setPreDialogOpen(false)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={commitPreDraft}
            className="w-full max-w-[320px] bg-[#16191E] border border-[#232730] rounded-[6px] p-4"
          >
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[13px] font-medium text-[#F2F4F7]">PRE-GAIN 数値入力</h3>
              <span className="text-[12px] font-tnum text-[#636B78]">
                {MIN_PREGAIN_DB} – +{MAX_PREGAIN_DB} dB
              </span>
            </div>
            <input
              autoFocus
              type="number"
              step="0.1"
              value={preDraft}
              onChange={(e) => setPreDraft(e.target.value)}
              onFocus={(e) => e.target.select()}
              className="w-full h-11 px-3 bg-[#0D0F12] border border-[#232730] focus:border-[#4FA3C7] rounded-[4px] font-tnum text-[14px] text-[#F2F4F7] outline-none"
            />
            <div className="flex items-center justify-end gap-2 mt-4">
              <button
                type="button"
                onClick={() => setPreDialogOpen(false)}
                className="h-9 px-3.5 rounded-[4px] bg-[#1C2027] text-[12px] text-[#A1A8B3] hover:text-[#F2F4F7] whitespace-nowrap shrink-0"
              >
                キャンセル
              </button>
              <button
                type="submit"
                className="h-9 px-4 rounded-[4px] bg-[#1A313D] border border-[#4FA3C7] text-[12px] font-medium text-[#F2F4F7] whitespace-nowrap shrink-0"
              >
                適用
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
