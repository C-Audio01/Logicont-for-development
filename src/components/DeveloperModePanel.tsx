import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Cable, Play, RefreshCw, Square } from 'lucide-react';
import { dspEngine, type MonitorSourceType } from '../audio/dspEngine';

/**
 * 開発者モード専用パネル（リリース時に削除予定）
 * デバイスに登録されている実オーディオ入力・出力デバイスのみを列挙し、
 * 仮想オーディオケーブル等を通した音声にEQ・FXをリアルタイム適用します。
 */

interface RegisteredAudioDevice {
  deviceId: string;
  label: string;
}

interface DeveloperModePanelProps {
  enabled: boolean;
  dspEnabled: boolean;
  monitorSource: { type: MonitorSourceType; fileName: string | null };
  selectedInputId: string;
  selectedOutputId: string;
  onToggleEnabled: () => void;
  onChangeInputId: (deviceId: string) => void;
  onSyncOutputId: (deviceId: string) => void;
  onChangeOutputDevice: (deviceId: string, label: string) => Promise<{ ok: boolean; error?: string }>;
  onStartVirtualInput: (
    deviceId: string,
    label: string
  ) => Promise<{ ok: boolean; label?: string; error?: string }>;
  onStopInput: () => void;
  onDevicesRefreshed?: () => void;
}

export const DeveloperModePanel: React.FC<DeveloperModePanelProps> = ({
  enabled,
  dspEnabled,
  monitorSource,
  selectedInputId,
  selectedOutputId,
  onToggleEnabled,
  onChangeInputId,
  onSyncOutputId,
  onChangeOutputDevice,
  onStartVirtualInput,
  onStopInput,
  onDevicesRefreshed,
}) => {
  const [inputs, setInputs] = useState<RegisteredAudioDevice[]>([]);
  const [outputs, setOutputs] = useState<RegisteredAudioDevice[]>([]);
  const [statusMsg, setStatusMsg] = useState<{ text: string; isError?: boolean } | null>(null);
  const [scanning, setScanning] = useState(false);
  const [ioLevels, setIoLevels] = useState<{ inputDb: number; outputDb: number }>({
    inputDb: -60,
    outputDb: -60,
  });

  const sinkSupported = useMemo(() => dspEngine.isSinkSelectionSupported(), []);

  const enumerateAudioDevices = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      setInputs([]);
      setOutputs([]);
      return;
    }
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const rawIn = all.filter((d) => d.kind === 'audioinput' && d.deviceId);
      const rawOut = all.filter((d) => d.kind === 'audiooutput' && d.deviceId);

      const mappedIn: RegisteredAudioDevice[] = rawIn.map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label.trim() || `未許可入力デバイス #${idx + 1} (${d.deviceId.slice(0, 6)})`,
      }));

      const mappedOut: RegisteredAudioDevice[] = rawOut.map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label.trim() || `未許可出力デバイス #${idx + 1} (${d.deviceId.slice(0, 6)})`,
      }));

      setInputs(mappedIn);
      setOutputs(mappedOut);

      if (mappedIn.length > 0 && !mappedIn.some((d) => d.deviceId === selectedInputId)) {
        onChangeInputId(mappedIn[0].deviceId);
      }
      if (mappedOut.length > 0 && !mappedOut.some((d) => d.deviceId === selectedOutputId)) {
        onSyncOutputId(mappedOut[0].deviceId);
      }
    } catch {
      setStatusMsg({ text: '登録デバイスの取得に失敗しました', isError: true });
    }
  }, [onChangeInputId, onSyncOutputId, selectedInputId, selectedOutputId]);

  useEffect(() => {
    if (!enabled) return;
    void enumerateAudioDevices();
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    const onChange = () => {
      void enumerateAudioDevices();
    };
    md?.addEventListener?.('devicechange', onChange);
    return () => {
      md?.removeEventListener?.('devicechange', onChange);
    };
  }, [enabled, enumerateAudioDevices]);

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

  const handleRequestPermissionAndScan = async () => {
    setScanning(true);
    setStatusMsg(null);
    try {
      if (navigator.mediaDevices?.getUserMedia) {
        const tempStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
        for (const track of tempStream.getTracks()) {
          track.stop();
        }
      }
      await enumerateAudioDevices();
      onDevicesRefreshed?.();
      setStatusMsg({ text: '端末に登録されているオーディオデバイス一覧を更新しました' });
    } catch (err) {
      await enumerateAudioDevices();
      setStatusMsg({
        text:
          err instanceof Error
            ? `オーディオ権限が拒否されました (${err.message})`
            : 'オーディオ権限が拒否されました',
        isError: true,
      });
    } finally {
      setScanning(false);
    }
  };

  const handleToggleInputCapture = async () => {
    setStatusMsg(null);
    if (isVirtualInputActive) {
      onStopInput();
      return;
    }

    const chosen = inputs.find((d) => d.deviceId === selectedInputId) ?? inputs[0];
    if (!chosen) {
      setStatusMsg({
        text: '登録された入力デバイスがありません。「権限取得・再スキャン」を実行してください',
        isError: true,
      });
      return;
    }

    const res = await onStartVirtualInput(chosen.deviceId, chosen.label);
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

  const handleSelectOutput = async (nextId: string) => {
    setStatusMsg(null);
    const chosen = outputs.find((d) => d.deviceId === nextId);
    if (!chosen) return;
    const res = await onChangeOutputDevice(chosen.deviceId, chosen.label);
    if (!res.ok && res.error) {
      setStatusMsg({ text: res.error, isError: true });
    } else {
      setStatusMsg({
        text: `出力先を変更しました: ${chosen.label}`,
      });
    }
  };

  const dbToPct = (db: number) => Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
  const hasUnlabeledDevices =
    inputs.some((d) => d.label.startsWith('未許可入力デバイス')) ||
    outputs.some((d) => d.label.startsWith('未許可出力デバイス'));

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
            登録済みオーディオ入出力デバイス選択（仮想ケーブル対応・EQ/FX適用）
          </div>
        </div>
        <button
          type="button"
          onClick={onToggleEnabled}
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
              <span>
                登録デバイス検出: IN {inputs.length} / OUT {outputs.length}
              </span>
            </div>
            <button
              type="button"
              onClick={handleRequestPermissionAndScan}
              disabled={scanning}
              className="h-8 px-2.5 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[12px] text-[#4FA3C7] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
              <span>{hasUnlabeledDevices || inputs.length === 0 ? '権限取得・再スキャン' : 'デバイス再スキャン'}</span>
            </button>
          </div>

          {/* Registered Input Device Selector */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="dev-input-device" className="text-[12px] text-[#A1A8B3]">
                入力デバイス
              </label>
              <span className="text-[11px] font-tnum text-[#636B78]">
                RAW PCM (AEC/NS/AGC OFF)
              </span>
            </div>
            <div className="flex items-center gap-2">
              <select
                id="dev-input-device"
                value={inputs.length > 0 ? selectedInputId : ''}
                onChange={(e) => onChangeInputId(e.target.value)}
                disabled={isVirtualInputActive || inputs.length === 0}
                className="flex-1 min-w-0 h-9 px-2.5 bg-[#0D0F12] border border-[#232730] focus:border-[#4FA3C7] rounded-[4px] text-[12px] text-[#F2F4F7] outline-none disabled:opacity-60"
              >
                {inputs.length === 0 ? (
                  <option value="">登録された入力デバイスがありません</option>
                ) : (
                  inputs.map((dev) => (
                    <option key={dev.deviceId} value={dev.deviceId}>
                      {dev.label}
                    </option>
                  ))
                )}
              </select>

              <button
                type="button"
                onClick={() => void handleToggleInputCapture()}
                disabled={!isVirtualInputActive && inputs.length === 0}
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

          {/* Registered Output Device Selector */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="dev-output-device" className="text-[12px] text-[#A1A8B3]">
                出力デバイス
              </label>
              <span className="text-[11px] font-tnum text-[#636B78]">
                {sinkSupported ? '出力切替対応' : '出力切替非対応ブラウザ'}
              </span>
            </div>
            <select
              id="dev-output-device"
              value={outputs.length > 0 ? selectedOutputId : ''}
              onChange={(e) => void handleSelectOutput(e.target.value)}
              disabled={!sinkSupported || outputs.length === 0}
              className="w-full h-9 px-2.5 bg-[#0D0F12] border border-[#232730] focus:border-[#4FA3C7] rounded-[4px] text-[12px] text-[#F2F4F7] outline-none disabled:opacity-60"
            >
              {outputs.length === 0 ? (
                <option value="">登録された出力デバイスがありません</option>
              ) : (
                outputs.map((dev) => (
                  <option key={dev.deviceId} value={dev.deviceId}>
                    {dev.label}
                  </option>
                ))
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
