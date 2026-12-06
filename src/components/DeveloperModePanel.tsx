import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Cable, Play, RefreshCw, Square } from 'lucide-react';
import { dspEngine, type MonitorSourceType } from '../audio/dspEngine';

/**
 * 開発者モード専用パネル（リリース時に削除予定）
 * Windows/OSに登録されている全オーディオ入出力デバイスを自動取得し、
 * CABLE Input / CABLE Output 等を含む全エンドポイントを自由選択して
 * EQ・FXパイプラインをリアルタイム適用します。
 */

export type AudioEndpointKind = 'audioinput' | 'audiooutput';

interface RegisteredAudioDevice {
  selectionKey: string;
  deviceId: string;
  kind: AudioEndpointKind;
  label: string;
  hasRealLabel: boolean;
}

interface MediaDevicesWithSelectOutput extends MediaDevices {
  selectAudioOutput?: (options?: { deviceId?: string }) => Promise<MediaDeviceInfo>;
}

interface DeveloperModePanelProps {
  enabled: boolean;
  dspEnabled: boolean;
  monitorSource: { type: MonitorSourceType; fileName: string | null };
  selectedInputKey: string;
  selectedOutputKey: string;
  onToggleEnabled: () => void;
  onChangeInputKey: (selectionKey: string) => void;
  onSyncOutputKey: (selectionKey: string) => void;
  onChangeOutputDevice: (
    deviceId: string,
    label: string,
    kind: AudioEndpointKind
  ) => Promise<{ ok: boolean; resolvedLabel?: string; error?: string }>;
  onStartVirtualInput: (
    deviceId: string,
    label: string,
    kind: AudioEndpointKind
  ) => Promise<{ ok: boolean; label?: string; error?: string }>;
  onStopInput: () => void;
  onDevicesRefreshed?: () => void;
}

function makeSelectionKey(kind: AudioEndpointKind, deviceId: string): string {
  return `${kind}:${deviceId}`;
}

export const DeveloperModePanel: React.FC<DeveloperModePanelProps> = ({
  enabled,
  dspEnabled,
  monitorSource,
  selectedInputKey,
  selectedOutputKey,
  onToggleEnabled,
  onChangeInputKey,
  onSyncOutputKey,
  onChangeOutputDevice,
  onStartVirtualInput,
  onStopInput,
  onDevicesRefreshed,
}) => {
  const [inputs, setInputs] = useState<RegisteredAudioDevice[]>([]);
  const [outputs, setOutputs] = useState<RegisteredAudioDevice[]>([]);
  const [statusMsg, setStatusMsg] = useState<{ text: string; isError?: boolean } | null>(null);
  const [scanning, setScanning] = useState(false);
  const [switchingInput, setSwitchingInput] = useState(false);
  const [ioLevels, setIoLevels] = useState<{ inputDb: number; outputDb: number }>({
    inputDb: -60,
    outputDb: -60,
  });

  // Stable refs so enumeration/effects never re-trigger parent render loops
  const selectedInputKeyRef = useRef(selectedInputKey);
  selectedInputKeyRef.current = selectedInputKey;
  const selectedOutputKeyRef = useRef(selectedOutputKey);
  selectedOutputKeyRef.current = selectedOutputKey;
  const onChangeInputKeyRef = useRef(onChangeInputKey);
  onChangeInputKeyRef.current = onChangeInputKey;
  const onSyncOutputKeyRef = useRef(onSyncOutputKey);
  onSyncOutputKeyRef.current = onSyncOutputKey;
  const onDevicesRefreshedRef = useRef(onDevicesRefreshed);
  onDevicesRefreshedRef.current = onDevicesRefreshed;
  const scanInFlightRef = useRef(false);

  const sinkSupported = useMemo(() => dspEngine.isSinkSelectionSupported(), []);
  const supportsSelectAudioOutput = useMemo(
    () =>
      typeof navigator !== 'undefined' &&
      typeof (navigator.mediaDevices as MediaDevicesWithSelectOutput | undefined)
        ?.selectAudioOutput === 'function',
    []
  );

  const allEndpoints = useMemo(() => [...inputs, ...outputs], [inputs, outputs]);

  const enumerateAudioDevices = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      setInputs([]);
      setOutputs([]);
      return { inputs: [] as RegisteredAudioDevice[], outputs: [] as RegisteredAudioDevice[] };
    }
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const rawIn = all.filter((d) => d.kind === 'audioinput');
      const rawOut = all.filter((d) => d.kind === 'audiooutput');

      const mappedIn: RegisteredAudioDevice[] = rawIn.map((d, idx) => {
        const clean = d.label.trim();
        const id = d.deviceId || `unpermitted_in_${idx}`;
        return {
          selectionKey: makeSelectionKey('audioinput', id),
          deviceId: id,
          kind: 'audioinput',
          label: clean || `未許可録音デバイス #${idx + 1}`,
          hasRealLabel: clean.length > 0,
        };
      });

      const mappedOut: RegisteredAudioDevice[] = rawOut.map((d, idx) => {
        const clean = d.label.trim();
        const id = d.deviceId || `unpermitted_out_${idx}`;
        return {
          selectionKey: makeSelectionKey('audiooutput', id),
          deviceId: id,
          kind: 'audiooutput',
          label: clean || `未許可再生デバイス #${idx + 1}`,
          hasRealLabel: clean.length > 0,
        };
      });

      setInputs(mappedIn);
      setOutputs(mappedOut);

      const combined = [...mappedIn, ...mappedOut];

      if (
        combined.length > 0 &&
        !combined.some((d) => d.selectionKey === selectedInputKeyRef.current)
      ) {
        const preferredIn =
          mappedOut.find((d) => /cable\s*input/i.test(d.label)) ??
          mappedIn.find((d) => /cable\s*output/i.test(d.label)) ??
          mappedIn[0] ??
          combined[0];
        onChangeInputKeyRef.current(preferredIn.selectionKey);
      }

      if (
        combined.length > 0 &&
        !combined.some((d) => d.selectionKey === selectedOutputKeyRef.current)
      ) {
        const preferredOut =
          mappedIn.find((d) => /cable\s*output/i.test(d.label)) ??
          mappedOut.find((d) => /cable\s*input/i.test(d.label)) ??
          mappedOut[0] ??
          combined[0];
        onSyncOutputKeyRef.current(preferredOut.selectionKey);
      }

      return { inputs: mappedIn, outputs: mappedOut };
    } catch {
      setStatusMsg({ text: 'OS登録デバイスの取得に失敗しました', isError: true });
      return { inputs: [] as RegisteredAudioDevice[], outputs: [] as RegisteredAudioDevice[] };
    }
  }, []);

  const unlockAndScanAllDevices = useCallback(async () => {
    if (scanInFlightRef.current) return;
    scanInFlightRef.current = true;
    setScanning(true);
    setStatusMsg(null);
    try {
      if (navigator.mediaDevices?.getUserMedia) {
        const probeStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
        for (const track of probeStream.getTracks()) {
          track.stop();
        }
      }
      const res = await enumerateAudioDevices();
      onDevicesRefreshedRef.current?.();
      setStatusMsg({
        text: `Windowsデバイスを取得しました（録音 ${res.inputs.length}件 / 再生 ${res.outputs.length}件）`,
      });
    } catch (err) {
      await enumerateAudioDevices();
      setStatusMsg({
        text:
          err instanceof Error
            ? `オーディオデバイス列挙の権限が必要です (${err.message})`
            : 'オーディオデバイス列挙の権限が許可されませんでした',
        isError: true,
      });
    } finally {
      scanInFlightRef.current = false;
      setScanning(false);
    }
  }, [enumerateAudioDevices]);

  // Auto-enumerate when enabled + listen to Windows device hot-plug & permission changes
  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    const init = async () => {
      const res = await enumerateAudioDevices();
      if (cancelled || scanInFlightRef.current) return;

      const needsUnlock =
        res.inputs.some((d) => !d.hasRealLabel) ||
        res.outputs.some((d) => !d.hasRealLabel) ||
        (res.inputs.length <= 1 && res.outputs.length <= 1);

      if (needsUnlock && typeof navigator !== 'undefined' && navigator.permissions?.query) {
        try {
          const perm = await navigator.permissions.query({
            name: 'microphone' as PermissionName,
          });
          if (!cancelled && perm.state === 'granted') {
            await unlockAndScanAllDevices();
          }
        } catch {
          // Permissions API not supported in some browsers
        }
      }
    };

    void init();

    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    const handleDeviceChange = () => {
      void enumerateAudioDevices().then(() => {
        onDevicesRefreshedRef.current?.();
      });
    };
    md?.addEventListener?.('devicechange', handleDeviceChange);

    let permStatus: PermissionStatus | null = null;
    const handlePermChange = () => {
      void enumerateAudioDevices().then(() => {
        onDevicesRefreshedRef.current?.();
      });
    };
    if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
      void navigator.permissions
        .query({ name: 'microphone' as PermissionName })
        .then((status) => {
          if (cancelled) return;
          permStatus = status;
          permStatus.addEventListener?.('change', handlePermChange);
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
      md?.removeEventListener?.('devicechange', handleDeviceChange);
      permStatus?.removeEventListener?.('change', handlePermChange);
    };
  }, [enabled, enumerateAudioDevices, unlockAndScanAllDevices]);

  const isVirtualInputActive = monitorSource.type === 'virtual_cable';
  const isAnySignalActive = monitorSource.type !== 'off';

  useEffect(() => {
    if (!enabled || !isAnySignalActive) {
      setIoLevels({ inputDb: -60, outputDb: -60 });
      return;
    }
    let raf = 0;
    const tick = () => {
      setIoLevels(dspEngine.getIoLevelsDb());
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [enabled, isAnySignalActive]);

  const handleToggleDevModeClick = () => {
    const turningOn = !enabled;
    onToggleEnabled();
    if (turningOn) {
      void unlockAndScanAllDevices();
    }
  };

  const handleSelectInput = async (nextKey: string) => {
    setStatusMsg(null);
    onChangeInputKey(nextKey);
    const chosen = allEndpoints.find((d) => d.selectionKey === nextKey);
    if (isVirtualInputActive && chosen) {
      setSwitchingInput(true);
      const realDeviceId = chosen.deviceId.startsWith('unpermitted_') ? '' : chosen.deviceId;
      const res = await onStartVirtualInput(realDeviceId, chosen.label, chosen.kind);
      setSwitchingInput(false);
      if (!res.ok) {
        setStatusMsg({
          text: res.error ?? '入力デバイスの切り替えに失敗しました',
          isError: true,
        });
      } else {
        await enumerateAudioDevices();
        setStatusMsg({
          text: `入力デバイスを切り替えました: ${res.label ?? chosen.label}`,
        });
      }
    }
  };

  const handleToggleInputCapture = async () => {
    setStatusMsg(null);
    if (isVirtualInputActive) {
      onStopInput();
      return;
    }

    const chosen =
      allEndpoints.find((d) => d.selectionKey === selectedInputKey) ?? inputs[0] ?? outputs[0];
    if (!chosen) {
      await unlockAndScanAllDevices();
      return;
    }

    const realDeviceId = chosen.deviceId.startsWith('unpermitted_') ? '' : chosen.deviceId;
    const res = await onStartVirtualInput(realDeviceId, chosen.label, chosen.kind);
    if (!res.ok) {
      setStatusMsg({
        text: res.error ?? '入力デバイスの開始に失敗しました',
        isError: true,
      });
    } else {
      await enumerateAudioDevices();
      setStatusMsg({
        text: `入力接続中: ${res.label ?? chosen.label}（EQ・FX適用中）`,
      });
    }
  };

  const handleSelectOutput = async (nextKey: string) => {
    setStatusMsg(null);
    const chosen = allEndpoints.find((d) => d.selectionKey === nextKey);
    if (!chosen) return;
    onSyncOutputKey(chosen.selectionKey);
    const realDeviceId = chosen.deviceId.startsWith('unpermitted_') ? '' : chosen.deviceId;
    const res = await onChangeOutputDevice(realDeviceId, chosen.label, chosen.kind);
    if (!res.ok && res.error) {
      setStatusMsg({ text: res.error, isError: true });
    } else {
      setStatusMsg({
        text: `出力先を変更しました: ${res.resolvedLabel ?? chosen.label}`,
      });
    }
  };

  const handleSelectAudioOutputPrompt = async () => {
    setStatusMsg(null);
    const md = navigator.mediaDevices as MediaDevicesWithSelectOutput | undefined;
    if (!md?.selectAudioOutput) return;
    try {
      const selected = await md.selectAudioOutput();
      const res = await enumerateAudioDevices();
      if (selected.deviceId) {
        const label = selected.label || '選択された出力デバイス';
        const key = makeSelectionKey('audiooutput', selected.deviceId);
        onSyncOutputKey(key);
        await onChangeOutputDevice(selected.deviceId, label, 'audiooutput');
        setStatusMsg({
          text: `出力デバイスを追加・選択しました: ${label}（再生 ${res.outputs.length}件）`,
        });
      }
    } catch (err) {
      setStatusMsg({
        text:
          err instanceof Error
            ? `出力デバイスの選択がキャンセルされました (${err.message})`
            : '出力デバイスの選択がキャンセルされました',
        isError: true,
      });
    }
  };

  const dbToPct = (db: number) => Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
  const needsPermission =
    inputs.some((d) => !d.hasRealLabel) ||
    outputs.some((d) => !d.hasRealLabel) ||
    inputs.length === 0;

  return (
    <div className="bg-[#16191E] rounded-[6px] p-3.5 flex flex-col gap-3">
      {/* Header Row: Developer Mode Toggle */}
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-medium text-[#F2F4F7]">開発者モード</span>
            <span className="text-[11px] font-tnum text-[#C99E52] whitespace-nowrap">
              DEV · リリース時削除予定
            </span>
          </div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5">
            Windowsの全入出力デバイス（CABLE Input / CABLE Output 等）を自動取得・選択
          </div>
        </div>
        <button
          type="button"
          onClick={handleToggleDevModeClick}
          className={`h-8 px-3 rounded-[4px] border text-[12px] font-tnum whitespace-nowrap shrink-0 transition-colors ${
            enabled
              ? 'bg-[#2B2316] border-[#C99E52] text-[#C99E52]'
              : 'bg-[#1C2027] border-[#232730] text-[#A1A8B3] hover:text-[#F2F4F7]'
          }`}
        >
          {enabled ? 'ON' : 'OFF'}
        </button>
      </div>

      {enabled && (
        <div className="pt-2.5 border-t border-[#232730] flex flex-col gap-3">
          {/* Device Enumeration & Permission */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 text-[12px] text-[#A1A8B3]">
              <Cable className="w-3.5 h-3.5 text-[#4FA3C7] shrink-0" />
              <span className="font-tnum">
                Windows取得: 録音 {inputs.length}台 / 再生 {outputs.length}台
              </span>
            </div>
            <button
              type="button"
              onClick={() => void unlockAndScanAllDevices()}
              disabled={scanning}
              className="h-8 px-2.5 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[12px] text-[#4FA3C7] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
              <span>{needsPermission ? '全デバイス取得 (権限許可)' : 'デバイス再取得'}</span>
            </button>
          </div>

          {/* Registered Input Device Selector (Includes Windows Playback CABLE Input + Recording devices) */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="dev-input-device" className="text-[12px] text-[#A1A8B3]">
                入力デバイス（再生中も切替可）
              </label>
              <span className="text-[11px] font-tnum text-[#636B78]">
                RAW PCM (AEC/NS/AGC OFF)
              </span>
            </div>
            <div className="flex items-center gap-2">
              <select
                id="dev-input-device"
                value={allEndpoints.length > 0 ? selectedInputKey : ''}
                onChange={(e) => void handleSelectInput(e.target.value)}
                disabled={switchingInput || allEndpoints.length === 0}
                className="flex-1 min-w-0 h-9 px-2.5 bg-[#0D0F12] border border-[#232730] focus:border-[#4FA3C7] rounded-[4px] text-[12px] text-[#F2F4F7] outline-none disabled:opacity-60"
              >
                {allEndpoints.length === 0 ? (
                  <option value="">入力デバイスが見つかりません</option>
                ) : (
                  <>
                    {outputs.length > 0 && (
                      <optgroup label="Windows 再生 / ケーブル入力 (CABLE Input 等)">
                        {outputs.map((dev) => (
                          <option key={dev.selectionKey} value={dev.selectionKey}>
                            {dev.label}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {inputs.length > 0 && (
                      <optgroup label="Windows 録音デバイス">
                        {inputs.map((dev) => (
                          <option key={dev.selectionKey} value={dev.selectionKey}>
                            {dev.label}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </>
                )}
              </select>

              <button
                type="button"
                onClick={() => void handleToggleInputCapture()}
                disabled={switchingInput || (!isVirtualInputActive && allEndpoints.length === 0)}
                className={`h-9 px-3 rounded-[4px] border text-[12px] font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors disabled:opacity-40 ${
                  isVirtualInputActive
                    ? 'bg-[#2B2316] border-[#C99E52] text-[#C99E52]'
                    : 'bg-[#1A313D] border-[#4FA3C7] text-[#F2F4F7]'
                }`}
              >
                {isVirtualInputActive ? (
                  <>
                    <Square className="w-3 h-3" />
                    <span>入力停止</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3 h-3" />
                    <span>入力開始</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Registered Output Device Selector (Includes Windows Recording CABLE Output + Playback devices) */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="dev-output-device" className="text-[12px] text-[#A1A8B3]">
                出力デバイス
              </label>
              <div className="flex items-center gap-2">
                {supportsSelectAudioOutput && (
                  <button
                    type="button"
                    onClick={() => void handleSelectAudioOutputPrompt()}
                    className="text-[11px] text-[#4FA3C7] hover:underline whitespace-nowrap"
                  >
                    + 出力デバイスを許可
                  </button>
                )}
                <span className="text-[11px] font-tnum text-[#636B78]">
                  {sinkSupported ? '出力切替対応' : '出力切替非対応ブラウザ'}
                </span>
              </div>
            </div>
            <select
              id="dev-output-device"
              value={allEndpoints.length > 0 ? selectedOutputKey : ''}
              onChange={(e) => void handleSelectOutput(e.target.value)}
              disabled={!sinkSupported || allEndpoints.length === 0}
              className="w-full h-9 px-2.5 bg-[#0D0F12] border border-[#232730] focus:border-[#4FA3C7] rounded-[4px] text-[12px] text-[#F2F4F7] outline-none disabled:opacity-60"
            >
              {allEndpoints.length === 0 ? (
                <option value="">
                  出力デバイスが見つかりません（全デバイス取得を実行してください）
                </option>
              ) : (
                <>
                  {inputs.length > 0 && (
                    <optgroup label="Windows 録音 / ケーブル出力 (CABLE Output 等)">
                      {inputs.map((dev) => (
                        <option key={dev.selectionKey} value={dev.selectionKey}>
                          {dev.label}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {outputs.length > 0 && (
                    <optgroup label="Windows 再生デバイス">
                      {outputs.map((dev) => (
                        <option key={dev.selectionKey} value={dev.selectionKey}>
                          {dev.label}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </>
              )}
            </select>
          </div>

          {/* Signal Flow & Real-Time I/O Level Meters */}
          <div className="bg-[#0D0F12] rounded-[4px] p-2.5 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2 text-[11px] font-tnum">
              <span className="text-[#A1A8B3] truncate">
                SIGNAL: IN → PRE → EQ → FX → OUT
              </span>
              <span className={dspEnabled ? 'text-[#4FA3C7]' : 'text-[#C99E52]'}>
                {dspEnabled ? 'EQ・FX 適用中' : 'BYPASS (素通し)'}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-[11px] font-tnum">
                  <span className="text-[#636B78]">IN LEVEL</span>
                  <span className="text-[#F2F4F7]">
                    {isAnySignalActive ? `${ioLevels.inputDb.toFixed(1)} dB` : '-∞ dB'}
                  </span>
                </div>
                <div className="h-1.5 w-full bg-[#16191E] rounded-[2px] overflow-hidden">
                  <div
                    className="h-full bg-[#A1A8B3] transition-[width] duration-75"
                    style={{ width: `${isAnySignalActive ? dbToPct(ioLevels.inputDb) : 0}%` }}
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-[11px] font-tnum">
                  <span className="text-[#636B78]">OUT LEVEL</span>
                  <span className="text-[#4FA3C7]">
                    {isAnySignalActive ? `${ioLevels.outputDb.toFixed(1)} dB` : '-∞ dB'}
                  </span>
                </div>
                <div className="h-1.5 w-full bg-[#16191E] rounded-[2px] overflow-hidden">
                  <div
                    className="h-full bg-[#4FA3C7] transition-[width] duration-75"
                    style={{ width: `${isAnySignalActive ? dbToPct(ioLevels.outputDb) : 0}%` }}
                  />
                </div>
              </div>
            </div>
          </div>

          {statusMsg && (
            <div
              className={`text-[12px] px-2.5 py-1.5 rounded-[4px] ${
                statusMsg.isError
                  ? 'bg-[#2B2316] text-[#C99E52]'
                  : 'bg-[#1A313D] text-[#F2F4F7]'
              }`}
            >
              {statusMsg.text}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
