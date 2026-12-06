import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, GripVertical, Lock, Plus, Unlock, X } from 'lucide-react';
import type { FxModuleState, FxParamSpec } from '../types/dsp';
import { getFxDefinition } from '../data/fxCatalog';
import { clamp } from '../audio/biquadMath';
import { dspEngine } from '../audio/dspEngine';

interface FxPipelineScreenProps {
  activePresetId: string | null;
  activePresetName: string;
  fxPresetCount: number;
  isModified: boolean;
  modules: FxModuleState[];
  longPressMs: number;
  isMonitoring: boolean;
  onOpenPresetBrowser: () => void;
  onUpdatePreset: () => void;
  onOpenLibrary: () => void;
  onToggleAllExpand: () => void;
  onToggleExpand: (id: string) => void;
  onToggleLock: (id: string) => void;
  onToggleEnabled: (id: string) => void;
  onDeleteModule: (id: string) => void;
  onReorderModules: (fromIndex: number, toIndex: number) => void;
  onUpdateParam: (id: string, key: string, value: number) => void;
}

interface FxNumericReadoutProps {
  spec: FxParamSpec;
  value: number;
  locked: boolean;
  longPressMs: number;
  onOpenInput: () => void;
}

const FxNumericReadout: React.FC<FxNumericReadoutProps> = ({
  spec,
  value,
  locked,
  longPressMs,
  onOpenInput,
}) => {
  const [holding, setHolding] = useState(false);
  const timerRef = useRef<number | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setHolding(false);
  };

  const decimals = spec.decimals ?? 0;

  return (
    <span
      role="button"
      tabIndex={locked ? -1 : 0}
      title={locked ? 'LOCK中は編集不可' : '長押しで数値を直接入力'}
      onKeyDown={(e) => {
        if (locked) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpenInput();
        }
      }}
      onPointerDown={(e) => {
        if (locked || (e.button !== 0 && e.pointerType === 'mouse')) return;
        e.stopPropagation();
        startRef.current = { x: e.clientX, y: e.clientY };
        setHolding(true);
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          setHolding(false);
          onOpenInput();
        }, longPressMs);
      }}
      onPointerMove={(e) => {
        if (!startRef.current || timerRef.current === null) return;
        if (Math.hypot(e.clientX - startRef.current.x, e.clientY - startRef.current.y) > 10) {
          clearTimer();
          startRef.current = null;
        }
      }}
      onPointerUp={() => {
        clearTimer();
        startRef.current = null;
      }}
      onPointerCancel={() => {
        clearTimer();
        startRef.current = null;
      }}
      onContextMenu={(e) => e.preventDefault()}
      className={`relative px-2 py-0.5 rounded-[4px] text-[12px] font-tnum select-none overflow-hidden transition-colors ${
        locked
          ? 'text-[#636B78] cursor-not-allowed'
          : holding
          ? 'bg-[#1A313D] text-[#4FA3C7] cursor-pointer'
          : 'bg-[#0D0F12] text-[#F2F4F7] hover:bg-[#1C2027] cursor-pointer'
      }`}
    >
      {value.toFixed(decimals)} {spec.unit}
      <span
        className="absolute bottom-0 left-0 h-[2px] bg-[#4FA3C7]"
        style={{
          width: holding ? '100%' : '0%',
          transition: holding ? `width ${longPressMs}ms linear` : 'width 80ms linear',
        }}
      />
    </span>
  );
};

export const FxPipelineScreen: React.FC<FxPipelineScreenProps> = ({
  activePresetId,
  activePresetName,
  fxPresetCount,
  isModified,
  modules,
  longPressMs,
  isMonitoring,
  onOpenPresetBrowser,
  onUpdatePreset,
  onOpenLibrary,
  onToggleAllExpand,
  onToggleExpand,
  onToggleLock,
  onToggleEnabled,
  onDeleteModule,
  onReorderModules,
  onUpdateParam,
}) => {
  const anyExpanded = modules.some((m) => m.expanded);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [grDb, setGrDb] = useState(0);
  const [editingParam, setEditingParam] = useState<{
    moduleId: string;
    spec: FxParamSpec;
    draft: string;
  } | null>(null);
  const cardRefs = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    const hasDynamics = modules.some((m) => m.enabled && getFxDefinition(m.type)?.hasGrMeter);
    if (!hasDynamics || !isMonitoring) {
      setGrDb(0);
      return;
    }
    let raf = 0;
    const poll = () => {
      setGrDb(dspEngine.getGainReductionDb());
      raf = requestAnimationFrame(poll);
    };
    raf = requestAnimationFrame(poll);
    return () => cancelAnimationFrame(raf);
  }, [modules, isMonitoring]);

  const handleGripPointerDown = (index: number, e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragIndex(index);
  };

  const handleGripPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (dragIndex === null) return;
    const pointerY = e.clientY;
    for (let i = 0; i < cardRefs.current.length; i++) {
      const el = cardRefs.current[i];
      if (!el || i === dragIndex) continue;
      const rect = el.getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      if (i < dragIndex && pointerY < midY) {
        onReorderModules(dragIndex, i);
        setDragIndex(i);
        break;
      } else if (i > dragIndex && pointerY > midY) {
        onReorderModules(dragIndex, i);
        setDragIndex(i);
        break;
      }
    }
  };

  const handleGripPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (dragIndex !== null) {
      setDragIndex(null);
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    }
  };

  const commitNumericParam = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingParam) return;
    const parsed = parseFloat(editingParam.draft);
    if (!Number.isNaN(parsed)) {
      const decimals = editingParam.spec.decimals ?? 0;
      const clamped = clamp(parsed, editingParam.spec.min, editingParam.spec.max);
      onUpdateParam(
        editingParam.moduleId,
        editingParam.spec.key,
        Number(clamped.toFixed(decimals))
      );
    }
    setEditingParam(null);
  };

  const canUpdate = isModified && activePresetId !== null;

  return (
    <div className="flex flex-col gap-2.5 h-full min-h-0">
      {/* 1-Row FX Preset Bar with explicit 更新 button */}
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
            FX一覧 ({fxPresetCount})
          </button>
        </div>
      </div>

      {/* Toolbar */}
      <div className="flex items-center justify-between px-0.5 shrink-0">
        <span className="text-[12px] font-medium tracking-wide text-[#A1A8B3]">
          EFFECT PIPELINE ({modules.length})
        </span>
        <div className="flex items-center gap-1.5">
          {modules.length > 0 && (
            <button
              type="button"
              onClick={onToggleAllExpand}
              className="h-8 px-2.5 rounded-[4px] bg-[#16191E] hover:bg-[#1C2027] text-[12px] text-[#A1A8B3] hover:text-[#F2F4F7] whitespace-nowrap shrink-0 transition-colors"
            >
              {anyExpanded ? '全畳み' : '全展開'}
            </button>
          )}
          <button
            type="button"
            onClick={onOpenLibrary}
            className="h-8 px-2.5 rounded-[4px] bg-[#1A313D] border border-[#4FA3C7] text-[12px] text-[#F2F4F7] flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>追加</span>
          </button>
        </div>
      </div>

      {/* Pipeline Signal Flow List */}
      {modules.length === 0 ? (
        <div className="flex-1 bg-[#16191E] rounded-[6px] flex flex-col items-center justify-center p-6 text-center gap-3">
          <p className="text-[13px] text-[#A1A8B3]">
            エフェクトモジュールがパイプラインにありません
          </p>
          <button
            type="button"
            onClick={onOpenLibrary}
            className="h-9 px-4 rounded-[4px] bg-[#1A313D] border border-[#4FA3C7] text-[12px] font-medium text-[#F2F4F7] whitespace-nowrap shrink-0"
          >
            Select から追加
          </button>
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-2 pb-2">
          {modules.map((mod, idx) => {
            const def = getFxDefinition(mod.type);
            const isDragging = dragIndex === idx;
            const grWidthPct = Math.min(100, (grDb / 12) * 100);

            return (
              <div
                key={mod.id}
                ref={(el) => {
                  cardRefs.current[idx] = el;
                }}
                className={`rounded-[4px] transition-colors ${
                  isDragging ? 'bg-[#1C2027] outline outline-1 outline-[#4FA3C7]' : 'bg-[#16191E]'
                }`}
              >
                {/* Module Header */}
                <div className="min-h-[44px] px-2 py-1.5 flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0 flex-1">
                    <button
                      type="button"
                      aria-label="ドラッグして並び替え"
                      onPointerDown={(e) => handleGripPointerDown(idx, e)}
                      onPointerMove={handleGripPointerMove}
                      onPointerUp={handleGripPointerUp}
                      onPointerCancel={handleGripPointerUp}
                      className="w-7 h-8 flex items-center justify-center text-[#636B78] hover:text-[#F2F4F7] cursor-grab active:cursor-grabbing touch-none shrink-0"
                    >
                      <GripVertical className="w-4 h-4" />
                    </button>

                    <button
                      type="button"
                      onClick={() => onToggleExpand(mod.id)}
                      className="flex items-center gap-1.5 min-w-0 flex-1 text-left py-1"
                    >
                      <span
                        className={`text-[13px] font-medium truncate ${
                          mod.enabled ? 'text-[#F2F4F7]' : 'text-[#636B78]'
                        }`}
                      >
                        {mod.type}
                      </span>
                      {mod.expanded ? (
                        <ChevronUp className="w-3.5 h-3.5 text-[#636B78] shrink-0" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 text-[#636B78] shrink-0" />
                      )}
                    </button>
                  </div>

                  {/* Trailing Header Controls */}
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => onToggleLock(mod.id)}
                      className={`h-7 px-2 rounded-[4px] text-[11px] font-tnum flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
                        mod.locked
                          ? 'bg-[#2B2316] border border-[#C99E52] text-[#C99E52]'
                          : 'bg-[#1C2027] text-[#636B78] hover:text-[#A1A8B3]'
                      }`}
                    >
                      {mod.locked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                      <span>LOCK</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onToggleEnabled(mod.id)}
                      className={`h-7 px-2.5 rounded-[4px] text-[11px] font-tnum whitespace-nowrap shrink-0 transition-colors ${
                        mod.enabled
                          ? 'bg-[#1A313D] border border-[#4FA3C7] text-[#F2F4F7]'
                          : 'bg-[#1C2027] text-[#636B78]'
                      }`}
                    >
                      {mod.enabled ? 'ON' : 'OFF'}
                    </button>

                    <button
                      type="button"
                      aria-label={`${mod.type} を削除`}
                      onClick={() => onDeleteModule(mod.id)}
                      className="w-7 h-7 rounded-[4px] flex items-center justify-center text-[#636B78] hover:text-[#F2F4F7] hover:bg-[#1C2027] shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Expanded Parameter Sliders & Long-Press Numeric Readouts */}
                {mod.expanded && def && (
                  <div className="px-3 pb-3 pt-2.5 border-t border-[#232730] flex flex-col gap-3">
                    {def.hasGrMeter && (
                      <div className="flex flex-col gap-1">
                        <div className="flex items-center justify-between text-[11px] font-tnum">
                          <span className="text-[#636B78]">GAIN REDUCTION</span>
                          <span className="text-[#C99E52]">
                            {mod.enabled && isMonitoring ? `-${grDb.toFixed(1)} dB` : '0.0 dB'}
                          </span>
                        </div>
                        <div className="h-1.5 w-full bg-[#0D0F12] rounded-[2px] overflow-hidden flex justify-end">
                          <div
                            className="h-full bg-[#C99E52] transition-[width] duration-75"
                            style={{ width: `${mod.enabled && isMonitoring ? grWidthPct : 0}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {def.params.map((spec) => {
                      const val = mod.params[spec.key] ?? spec.defaultValue;
                      const pct = ((val - spec.min) / (spec.max - spec.min)) * 100;
                      const decimals = spec.decimals ?? 0;

                      return (
                        <div key={spec.key} className="flex flex-col gap-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12px] text-[#A1A8B3]">{spec.label}</span>
                            <FxNumericReadout
                              spec={spec}
                              value={val}
                              locked={mod.locked}
                              longPressMs={longPressMs}
                              onOpenInput={() =>
                                setEditingParam({
                                  moduleId: mod.id,
                                  spec,
                                  draft: val.toFixed(decimals),
                                })
                              }
                            />
                          </div>
                          <div className="relative h-5 flex items-center">
                            <div className="w-full h-1 bg-[#0D0F12] rounded-[2px] overflow-hidden">
                              <div
                                className={`h-full ${mod.locked ? 'bg-[#636B78]' : 'bg-[#4FA3C7]'}`}
                                style={{ width: `${Math.max(0, Math.min(100, pct))}%` }}
                              />
                            </div>
                            <input
                              type="range"
                              min={spec.min}
                              max={spec.max}
                              step={spec.step}
                              value={val}
                              disabled={mod.locked}
                              onChange={(e) =>
                                onUpdateParam(mod.id, spec.key, parseFloat(e.target.value))
                              }
                              className="dsp-slider absolute inset-0 w-full bg-transparent"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* FX Parameter Direct Numeric Input Dialog */}
      {editingParam && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4"
          onClick={() => setEditingParam(null)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={commitNumericParam}
            className="w-full max-w-[320px] bg-[#16191E] border border-[#232730] rounded-[6px] p-4"
          >
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[13px] font-medium text-[#F2F4F7]">
                {editingParam.spec.label} 数値入力
              </h3>
              <span className="text-[12px] font-tnum text-[#636B78]">
                {editingParam.spec.min} – {editingParam.spec.max} {editingParam.spec.unit}
              </span>
            </div>
            <input
              autoFocus
              type="number"
              step="any"
              value={editingParam.draft}
              onChange={(e) =>
                setEditingParam((prev) => (prev ? { ...prev, draft: e.target.value } : null))
              }
              onFocus={(e) => e.target.select()}
              className="w-full h-11 px-3 bg-[#0D0F12] border border-[#232730] focus:border-[#4FA3C7] rounded-[4px] font-tnum text-[14px] text-[#F2F4F7] outline-none"
            />
            <div className="flex items-center justify-end gap-2 mt-4">
              <button
                type="button"
                onClick={() => setEditingParam(null)}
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
