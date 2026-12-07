import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, AlertTriangle, Cable, Play, RefreshCw, Square, Trash2 } from 'lucide-react';
import {
  dspEngine,
  type DspDiagnosticLogEntry,
  type MonitorSourceType,
  type PipelineDiagnostics,
} from '../audio/dspEngine';

/**
 * 開発者モード専用パネル（リリース時に削除予定）
 * Windows/OSに登録されている全オーディオ入出力デバイスを自動取得し、
 * CABLE Input / CABLE Output 等を含む全エンドポイントを自由選択して
 * 入力 → DSP (EQ・FX) → 出力 の信号経路を独立検証・ログ監視します。
 */

export type AudioEndpointKind = 'audioinput' | 'audiooutput';

interface RegisteredAudioDevice {
  selectionKey: string;
  deviceId: string;
  groupId: string;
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
  ) => Promise<{ ok: boolean; resolvedLabel?: string; effectiveDeviceId?: string; error?: string }>;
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

function isVirtualCableLabel(label: string): boolean {
  return /cable|vb-audio|voicemeeter|virtual|loopback|vaio|hi-fi|vac|ケーブル|ステレオ\s*ミキサー|stereo\s*mix/i.test(
    label
  );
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
  const [verifying, setVerifying] = useState(false);
  const [ioLevels, setIoLevels] = useState<{ inputDb: number; outputDb: number }>({
    inputDb: -60,
    outputDb: -60,
  });
  const [diagnostics, setDiagnostics] = useState<PipelineDiagnostics>(() =>
    dspEngine.getPipelineDiagnostics()
  );
  const [logs, setLogs] = useState<DspDiagnosticLogEntry[]>(() => dspEngine.getLogs());

  // Stable refs so enumeration/effects never re-trigger parent render loops
  const selectedInputKeyRef = useRef(selectedInputKey);
  selectedInputKeyRef.current = selectedInputKey;
  const selectedOutputKeyRef = useRef(selectedOutputKey);
  selectedOutputKeyRef.current = selectedOutputKey;
  const onChangeInputKeyRef = useRef(onChangeInputKey);
  onChangeInputKeyRef.current = onChangeInputKey;
  const onSyncOutputKeyRef = useRef(onSyncOutputKey);
  onSyncOutputKeyRef.current = onSyncOutputKey;
  const onChangeOutputDeviceRef = useRef(onChangeOutputDevice);
  onChangeOutputDeviceRef.current = onChangeOutputDevice;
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

  const syncOutputEndpointToDsp = useCallback(async (endpoint: RegisteredAudioDevice) => {
    const realDeviceId = endpoint.deviceId.startsWith('unpermitted_') ? '' : endpoint.deviceId;
    const res = await onChangeOutputDeviceRef.current(realDeviceId, endpoint.label, endpoint.kind);
    if (res.ok) {
      onSyncOutputKeyRef.current(endpoint.selectionKey);
    } else if (res.error) {
      setStatusMsg({ text: res.error, isError: true });
    }
    setDiagnostics(dspEngine.getPipelineDiagnostics());
    return res;
  }, []);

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
          groupId: d.groupId || '',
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
          groupId: d.groupId || '',
          kind: 'audiooutput',
          label: clean || `未許可再生デバイス #${idx + 1}`,
          hasRealLabel: clean.length > 0,
        };
      });

      setInputs(mappedIn);
      setOutputs(mappedOut);

      const combined = [...mappedIn, ...mappedOut];

      let resolvedInDevice = combined.find((d) => d.selectionKey === selectedInputKeyRef.current);
      if (combined.length > 0 && !resolvedInDevice) {
        resolvedInDevice =
          mappedOut.find((d) => /cable\s*input/i.test(d.label)) ??
          mappedIn.find((d) => /cable\s*output/i.test(d.label)) ??
          mappedOut.find((d) => isVirtualCableLabel(d.label)) ??
          mappedIn.find((d) => isVirtualCableLabel(d.label)) ??
          mappedIn[0] ??
          combined[0];
        onChangeInputKeyRef.current(resolvedInDevice.selectionKey);
      }

      let resolvedOutDevice = combined.find((d) => d.selectionKey === selectedOutputKeyRef.current);
      if (combined.length > 0 && !resolvedOutDevice) {
        const isNotSameCableAsInput = (cand: RegisteredAudioDevice) =>
          !resolvedInDevice || !dspEngine.areEndpointsSameCable(resolvedInDevice, cand);

        // Never auto-pair Output to the exact same virtual cable as Input (avoids silent feedback loop).
        // Prefer physical playback outputs (default or non-cable speakers/headphones) first, then another cable.
        resolvedOutDevice =
          mappedOut.find(
            (d) =>
              d.deviceId === 'default' &&
              !isVirtualCableLabel(d.label) &&
              isNotSameCableAsInput(d)
          ) ??
          mappedOut.find((d) => !isVirtualCableLabel(d.label) && isNotSameCableAsInput(d)) ??
          mappedOut.find((d) => isNotSameCableAsInput(d)) ??
          mappedIn.find((d) => isNotSameCableAsInput(d)) ??
          mappedOut[0] ??
          combined[0];

        if (resolvedOutDevice) {
          onSyncOutputKeyRef.current(resolvedOutDevice.selectionKey);
        }
      }

      // Guarantee the DSP sink matches the resolved UI output device
      if (resolvedOutDevice && !resolvedOutDevice.deviceId.startsWith('unpermitted_')) {
        const currentDspOutId = dspEngine.getOutputDeviceId();
        if (currentDspOutId !== resolvedOutDevice.deviceId) {
          void syncOutputEndpointToDsp(resolvedOutDevice);
        }
      }

      return { inputs: mappedIn, outputs: mappedOut };
    } catch {
      setStatusMsg({ text: 'OS登録デバイスの取得に失敗しました', isError: true });
      return { inputs: [] as RegisteredAudioDevice[], outputs: [] as RegisteredAudioDevice[] };
    }
  }, [syncOutputEndpointToDsp]);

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

  // Subscribe to DSP engine diagnostic logs while Developer Mode is mounted/enabled
  useEffect(() => {
    setLogs(dspEngine.getLogs());
    const unsub = dspEngine.subscribeLogs(() => {
      setLogs(dspEngine.getLogs());
      setDiagnostics(dspEngine.getPipelineDiagnostics());
    });
    return unsub;
  }, []);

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
      setDiagnostics(dspEngine.getPipelineDiagnostics());
    };

    void init();

    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    const handleDeviceChange = () => {
      void enumerateAudioDevices().then(() => {
        onDevicesRefreshedRef.current?.();
        setDiagnostics(dspEngine.getPipelineDiagnostics());
      });
    };
    md?.addEventListener?.('devicechange', handleDeviceChange);

    let permStatus: PermissionStatus | null = null;
    const handlePermChange = () => {
      void enumerateAudioDevices().then(() => {
        onDevicesRefreshedRef.current?.();
        setDiagnostics(dspEngine.getPipelineDiagnostics());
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
    if (!enabled) return;
    setDiagnostics(dspEngine.getPipelineDiagnostics());
  }, [enabled, dspEnabled, monitorSource.type, monitorSource.fileName, selectedInputKey, selectedOutputKey]);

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
    const diagTimer = window.setInterval(() => {
      setDiagnostics(dspEngine.getPipelineDiagnostics());
    }, 350);
    return () => {
      cancelAnimationFrame(raf);
      window.clearInterval(diagTimer);
    };
  }, [enabled, isAnySignalActive]);

  const selectedInputDevice = useMemo(
    () => allEndpoints.find((d) => d.selectionKey === selectedInputKey) ?? null,
    [allEndpoints, selectedInputKey]
  );
  const selectedOutputDevice = useMemo(
    () => allEndpoints.find((d) => d.selectionKey === selectedOutputKey) ?? null,
    [allEndpoints, selectedOutputKey]
  );

  const isSameCableLoopback = useMemo(() => {
    if (!selectedInputDevice || !selectedOutputDevice) return false;
    return dspEngine.areEndpointsSameCable(selectedInputDevice, selectedOutputDevice);
  }, [selectedInputDevice, selectedOutputDevice]);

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
      if (selectedOutputDevice && !selectedOutputDevice.deviceId.startsWith('unpermitted_')) {
        await syncOutputEndpointToDsp(selectedOutputDevice);
      }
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
      setDiagnostics(dspEngine.getPipelineDiagnostics());
    }
  };

  const handleToggleInputCapture = async () => {
    setStatusMsg(null);
    if (isVirtualInputActive) {
      onStopInput();
      setDiagnostics(dspEngine.getPipelineDiagnostics());
      return;
    }

    const chosen =
      allEndpoints.find((d) => d.selectionKey === selectedInputKey) ?? inputs[0] ?? outputs[0];
    if (!chosen) {
      await unlockAndScanAllDevices();
      return;
    }

    setSwitchingInput(true);
    if (selectedOutputDevice && !selectedOutputDevice.deviceId.startsWith('unpermitted_')) {
      const outRes = await syncOutputEndpointToDsp(selectedOutputDevice);
      if (!outRes.ok && outRes.error) {
        setSwitchingInput(false);
        setStatusMsg({ text: `出力先設定エラー: ${outRes.error}`, isError: true });
        return;
      }
    }

    const realDeviceId = chosen.deviceId.startsWith('unpermitted_') ? '' : chosen.deviceId;
    const res = await onStartVirtualInput(realDeviceId, chosen.label, chosen.kind);
    setSwitchingInput(false);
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
    setDiagnostics(dspEngine.getPipelineDiagnostics());
  };

  const handleSelectOutput = async (nextKey: string) => {
    setStatusMsg(null);
    const chosen = allEndpoints.find((d) => d.selectionKey === nextKey);
    if (!chosen) return;
    const realDeviceId = chosen.deviceId.startsWith('unpermitted_') ? '' : chosen.deviceId;
    const res = await onChangeOutputDevice(realDeviceId, chosen.label, chosen.kind);
    if (res.ok) {
      onSyncOutputKey(chosen.selectionKey);
      setStatusMsg({
        text: `出力先を変更しました: ${res.resolvedLabel ?? chosen.label}`,
      });
    } else {
      setStatusMsg({
        text: res.error ?? '出力デバイスの変更に失敗しました',
        isError: true,
      });
    }
    setDiagnostics(dspEngine.getPipelineDiagnostics());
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
        const outRes = await onChangeOutputDevice(selected.deviceId, label, 'audiooutput');
        if (outRes.ok) {
          onSyncOutputKey(key);
          setStatusMsg({
            text: `出力デバイスを追加・選択しました: ${label}（再生 ${res.outputs.length}件）`,
          });
        } else if (outRes.error) {
          setStatusMsg({ text: outRes.error, isError: true });
        }
        setDiagnostics(dspEngine.getPipelineDiagnostics());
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

  const handleVerifySignalPath = async () => {
    setVerifying(true);
    setStatusMsg(null);
    if (selectedOutputDevice && !selectedOutputDevice.deviceId.startsWith('unpermitted_')) {
      const currentDspOutId = dspEngine.getOutputDeviceId();
      if (currentDspOutId !== selectedOutputDevice.deviceId) {
        await syncOutputEndpointToDsp(selectedOutputDevice);
      }
    }
    const res = await dspEngine.verifySignalPath(selectedOutputKey);
    setDiagnostics(dspEngine.getPipelineDiagnostics());
    setVerifying(false);
    setStatusMsg({
      text: res.summary,
      isError: !res.ok,
    });
  };

  const dbToPct = (db: number) => Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
  const needsPermission =
    inputs.some((d) => !d.hasRealLabel) ||
    outputs.some((d) => !d.hasRealLabel) ||
    inputs.length === 0;

  // Independent 3-stage status computation
  const inputStageOk =
    diagnostics.input.active &&
    (diagnostics.input.sourceType !== 'virtual_cable' || diagnostics.input.trackState === 'live');
  const dspStageOk =
    diagnostics.dsp.graphConnected &&
    (diagnostics.dsp.contextState === 'running' || !diagnostics.input.active);
  const selectedRawOutId = selectedOutputKey.replace(/^(audioinput|audiooutput):/, '');
  const outputSynced =
    !selectedRawOutId ||
    selectedRawOutId === 'default' ||
    diagnostics.output.configuredDeviceId === selectedRawOutId;
  const outputStageOk = !diagnostics.output.lastError && outputSynced;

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

          {/* Registered Input Device Selector */}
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

          {/* Registered Output Device Selector */}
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
                  {outputs.length > 0 && (
                    <optgroup label="Windows 再生デバイス (スピーカー / CABLE Input 等)">
                      {outputs.map((dev) => (
                        <option key={dev.selectionKey} value={dev.selectionKey}>
                          {dev.label}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {inputs.length > 0 && (
                    <optgroup label="Windows 録音 / ケーブル出力 (CABLE Output 等)">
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
          </div>

          {/* Same-cable Loopback Warning */}
          {isSameCableLoopback && (
            <div className="bg-[#2B2316] border border-[#C99E52] rounded-[4px] px-2.5 py-2 flex items-start gap-2 text-[12px] text-[#C99E52]">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                入力と出力が同じ仮想ケーブルを指しています（信号ループ／無音の原因）。出力デバイスにはスピーカー・ヘッドホン、または別系統のケーブルを選択してください。
              </span>
            </div>
          )}

          {/* Signal Flow & Real-Time I/O Level Meters */}
          <div className="bg-[#0D0F12] rounded-[4px] p-2.5 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2 text-[11px] font-tnum">
              <span className="text-[#A1A8B3] truncate">
                SIGNAL: IN → PRE → EQ → FX → OUT
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <span className={dspEnabled ? 'text-[#4FA3C7]' : 'text-[#C99E52]'}>
                  {dspEnabled ? 'EQ・FX 適用中' : 'BYPASS (素通し)'}
                </span>
                <button
                  type="button"
                  onClick={() => void handleVerifySignalPath()}
                  disabled={verifying}
                  className="h-6 px-2 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] border border-[#232730] text-[11px] text-[#F2F4F7] flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
                >
                  <Activity className="w-3 h-3 text-[#4FA3C7]" />
                  <span>{verifying ? '検証中...' : '経路検証'}</span>
                </button>
              </div>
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

            {/* Independent 3-Stage Verification Grid */}
            <div className="pt-2 mt-0.5 border-t border-[#1C2027] grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] font-tnum">
              <div className="flex flex-col gap-0.5">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[#636B78]">1. 入力接続</span>
                  <span
                    className={
                      inputStageOk
                        ? 'text-[#4FA3C7]'
                        : diagnostics.input.active
                        ? 'text-[#C99E52]'
                        : 'text-[#A1A8B3]'
                    }
                  >
                    {diagnostics.input.active
                      ? diagnostics.input.sourceType === 'virtual_cable'
                        ? diagnostics.input.trackState === 'live'
                          ? '受信中 (live)'
                          : `停止 (${diagnostics.input.trackState})`
                        : `再生中 (${diagnostics.input.sourceType})`
                      : '待機中'}
                  </span>
                </div>
                <div className="text-[#A1A8B3] truncate">
                  {diagnostics.input.label ?? selectedInputDevice?.label ?? '未選択'}
                  {diagnostics.input.channelCount
                    ? ` · ${diagnostics.input.channelCount}ch`
                    : ''}
                  {diagnostics.input.sampleRate
                    ? ` · ${(diagnostics.input.sampleRate / 1000).toFixed(1).replace(/\.0$/, '')}kHz`
                    : ''}
                </div>
              </div>

              <div className="flex flex-col gap-0.5">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[#636B78]">2. DSP処理</span>
                  <span
                    className={
                      dspStageOk
                        ? diagnostics.dsp.dspEnabled
                          ? 'text-[#4FA3C7]'
                          : 'text-[#C99E52]'
                        : 'text-[#C99E52]'
                    }
                  >
                    {diagnostics.dsp.contextState === 'uninitialized'
                      ? '未初期化'
                      : !diagnostics.dsp.graphConnected
                      ? 'グラフ未接続'
                      : diagnostics.dsp.dspEnabled
                      ? `稼働 (${diagnostics.dsp.contextState})`
                      : 'BYPASS'}
                  </span>
                </div>
                <div className="text-[#A1A8B3] truncate">
                  EQ {diagnostics.dsp.activeEqBandCount}バンド · FX {diagnostics.dsp.enabledFxCount}個 ·{' '}
                  {(diagnostics.dsp.sampleRate / 1000).toFixed(1).replace(/\.0$/, '')}kHz
                </div>
              </div>

              <div className="flex flex-col gap-0.5">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[#636B78]">3. 音声出力先</span>
                  <span className={outputStageOk ? 'text-[#4FA3C7]' : 'text-[#C99E52]'}>
                    {diagnostics.output.lastError
                      ? '出力エラー'
                      : outputSynced
                      ? `連動済 (${diagnostics.output.sinkRouteMode === 'element_fallback' ? 'Element' : 'Direct'})`
                      : '未同期'}
                  </span>
                </div>
                <div className="text-[#A1A8B3] truncate">
                  {selectedOutputDevice?.label ?? 'システム既定出力'}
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

          {/* Diagnostic Logs */}
          <div className="bg-[#0D0F12] rounded-[4px] p-2.5 flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-tnum text-[#A1A8B3]">
                パイプライン診断ログ ({logs.length})
              </span>
              {logs.length > 0 && (
                <button
                  type="button"
                  onClick={() => dspEngine.clearLogs()}
                  className="text-[11px] text-[#636B78] hover:text-[#F2F4F7] flex items-center gap-1 whitespace-nowrap"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>消去</span>
                </button>
              )}
            </div>
            {logs.length === 0 ? (
              <div className="text-[11px] font-tnum text-[#636B78]">
                入出力の開始・切替・検証ログがここに記録されます
              </div>
            ) : (
              <div className="max-h-28 overflow-y-auto flex flex-col gap-1 pr-1">
                {logs.slice(0, 15).map((entry) => (
                  <div
                    key={entry.id}
                    className={`text-[11px] font-tnum leading-snug break-all ${
                      entry.level === 'error'
                        ? 'text-[#C99E52]'
                        : entry.level === 'warn'
                        ? 'text-[#D4AF6A]'
                        : 'text-[#A1A8B3]'
                    }`}
                  >
                    <span className="text-[#636B78]">{entry.time}</span>{' '}
                    <span className="text-[#4FA3C7]">[{entry.stage}]</span> {entry.message}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
