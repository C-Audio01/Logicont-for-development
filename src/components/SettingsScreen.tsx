import React, { useRef, useState } from 'react';
import { Download, RefreshCw, RotateCcw, Upload, Volume2, Square, Music } from 'lucide-react';
import type { AppSettings } from '../types/dsp';
import type { MonitorSourceType } from '../audio/dspEngine';
import { ENABLE_DEVELOPER_MODE } from '../config/featureFlags';
import { refreshAppWithCachePurge } from '../utils/cacheReset';
import { DeveloperModePanel, type AudioEndpointKind } from './DeveloperModePanel';

interface SettingsScreenProps {
  settings: AppSettings;
  dspEnabled: boolean;
  shizukuConnected: boolean;
  envRouteLabel: string;
  monitorSource: { type: MonitorSourceType; fileName: string | null };
  devModeEnabled: boolean;
  devInputId: string;
  devOutputId: string;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onExportAll: () => void;
  onImportTxt: (file: File) => void;
  onRestartEngine: () => void;
  onSelectMonitorSource: (source: MonitorSourceType, file?: File) => void;
  onToggleDevMode: () => void;
  onChangeDevInputId: (selectionKey: string) => void;
  onSyncDevOutputId: (selectionKey: string) => void;
  onChangeDevOutputDevice: (
    deviceId: string,
    label: string,
    kind: AudioEndpointKind
  ) => Promise<{ ok: boolean; resolvedLabel?: string; effectiveDeviceId?: string; error?: string }>;
  onStartVirtualInput: (
    deviceId: string,
    label: string,
    kind: AudioEndpointKind
  ) => Promise<{ ok: boolean; label?: string; error?: string }>;
  onRefreshEnvDevices: () => void;
}

export const SettingsScreen: React.FC<SettingsScreenProps> = ({
  settings,
  dspEnabled,
  shizukuConnected,
  envRouteLabel,
  monitorSource,
  devModeEnabled,
  devInputId,
  devOutputId,
  onUpdateSettings,
  onExportAll,
  onImportTxt,
  onRestartEngine,
  onSelectMonitorSource,
  onToggleDevMode,
  onChangeDevInputId,
  onSyncDevOutputId,
  onChangeDevOutputDevice,
  onStartVirtualInput,
  onRefreshEnvDevices,
}) => {
  const txtInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const [restartNotice, setRestartNotice] = useState(false);

  const handleRestart = () => {
    onRestartEngine();
    setRestartNotice(true);
    window.setTimeout(() => setRestartNotice(false), 1400);
  };

  return (
    <div className="flex flex-col gap-2.5 h-full min-h-0 overflow-y-auto pb-2">
      {/* Environment Output & Shizuku Integration Status (Read-Only) */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[#F2F4F7]">Shizuku サービス連携</div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5 truncate">
            検出環境: {envRouteLabel}（システム環境から自動判定）
          </div>
        </div>
        <div
          className={`h-8 px-3 rounded-[4px] border text-[12px] font-tnum flex items-center whitespace-nowrap shrink-0 ${
            shizukuConnected
              ? 'bg-[#1A313D] border-[#4FA3C7] text-[#4FA3C7]'
              : 'bg-[#2B2316] border-[#C99E52] text-[#C99E52]'
          }`}
        >
          {shizukuConnected ? '連携済' : '未連携'}
        </div>
      </div>

      {/* Sample Rate */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[#F2F4F7]">内部サンプルレート</div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5">
            バイカッド係数および出力パイプラインの基準周波数
          </div>
        </div>
        <div className="flex items-center bg-[#0D0F12] rounded-[4px] p-0.5 shrink-0">
          {([48000, 96000] as const).map((sr) => {
            const active = settings.sampleRateHz === sr;
            return (
              <button
                key={sr}
                type="button"
                onClick={() => onUpdateSettings({ sampleRateHz: sr })}
                className={`h-8 px-2.5 rounded-[4px] text-[12px] font-tnum whitespace-nowrap shrink-0 transition-colors ${
                  active ? 'bg-[#1C2027] text-[#4FA3C7]' : 'text-[#A1A8B3] hover:text-[#F2F4F7]'
                }`}
              >
                {sr / 1000} kHz
              </button>
            );
          })}
        </div>
      </div>

      {/* EQ Long-Press Duration */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[#F2F4F7]">EQ長押し判定時間</div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5">
            周波数・ゲイン・Q値・PREの数値入力を開く長押し時間
          </div>
        </div>
        <div className="flex items-center bg-[#0D0F12] rounded-[4px] p-0.5 shrink-0">
          {([250, 400, 600] as const).map((ms) => {
            const active = settings.longPressMs === ms;
            return (
              <button
                key={ms}
                type="button"
                onClick={() => onUpdateSettings({ longPressMs: ms })}
                className={`h-8 px-2.5 rounded-[4px] text-[12px] font-tnum whitespace-nowrap shrink-0 transition-colors ${
                  active ? 'bg-[#1C2027] text-[#4FA3C7]' : 'text-[#A1A8B3] hover:text-[#F2F4F7]'
                }`}
              >
                {ms} ms
              </button>
            );
          })}
        </div>
      </div>

      {/* Foreground Notification & Quick Tile */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[#F2F4F7]">常駐通知・クイックタイル</div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5">
            システム通知バーとクイック設定タイルからの常時アクセス
          </div>
        </div>
        <button
          type="button"
          onClick={() =>
            onUpdateSettings({ persistentNotification: !settings.persistentNotification })
          }
          className={`h-8 px-3 rounded-[4px] text-[12px] font-tnum whitespace-nowrap shrink-0 transition-colors ${
            settings.persistentNotification
              ? 'bg-[#1A313D] border border-[#4FA3C7] text-[#F2F4F7]'
              : 'bg-[#1C2027] text-[#636B78]'
          }`}
        >
          {settings.persistentNotification ? '有効' : '無効'}
        </button>
      </div>

      {/* Bulk Text Backup / Restore (.txt) */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex flex-col gap-2.5">
        <div>
          <div className="text-[13px] font-medium text-[#F2F4F7]">
            全EQ・FX一括バックアップ (.txt)
          </div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5">
            Channel:L/R・Preamp・Filter形式のテキストファイルとして書き出し・読み込み
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onExportAll}
            className="h-9 px-3.5 rounded-[4px] bg-[#1A313D] border border-[#4FA3C7] text-[12px] font-medium text-[#F2F4F7] flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export All</span>
          </button>
          <button
            type="button"
            onClick={() => txtInputRef.current?.click()}
            className="h-9 px-3.5 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[12px] font-medium text-[#F2F4F7] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Import</span>
          </button>
          <input
            ref={txtInputRef}
            type="file"
            accept=".txt,text/plain"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onImportTxt(file);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {/* Real-time Audio Test Monitor (Web Audio Engine) */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-[13px] font-medium text-[#F2F4F7]">試聴モニター音源</div>
            <div className="text-[12px] text-[#A1A8B3] mt-0.5">
              リアルタイムWeb Audio DSPチェーンの試聴・FFT表示
            </div>
          </div>
          {monitorSource.type !== 'off' && (
            <button
              type="button"
              onClick={() => onSelectMonitorSource('off')}
              className="h-8 px-2.5 rounded-[4px] bg-[#2B2316] border border-[#C99E52] text-[12px] text-[#C99E52] flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <Square className="w-3 h-3" />
              <span>停止</span>
            </button>
          )}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() =>
              onSelectMonitorSource(
                monitorSource.type === 'pink_noise' ? 'off' : 'pink_noise'
              )
            }
            className={`h-9 px-3 rounded-[4px] text-[12px] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
              monitorSource.type === 'pink_noise'
                ? 'bg-[#1A313D] border border-[#4FA3C7] text-[#F2F4F7]'
                : 'bg-[#1C2027] text-[#A1A8B3] hover:text-[#F2F4F7]'
            }`}
          >
            <Volume2 className="w-3.5 h-3.5" />
            <span>ピンクノイズ</span>
          </button>

          <button
            type="button"
            onClick={() =>
              onSelectMonitorSource(
                monitorSource.type === 'warm_chord' ? 'off' : 'warm_chord'
              )
            }
            className={`h-9 px-3 rounded-[4px] text-[12px] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
              monitorSource.type === 'warm_chord'
                ? 'bg-[#1A313D] border border-[#4FA3C7] text-[#F2F4F7]'
                : 'bg-[#1C2027] text-[#A1A8B3] hover:text-[#F2F4F7]'
            }`}
          >
            <Music className="w-3.5 h-3.5" />
            <span>シンセコード</span>
          </button>

          <button
            type="button"
            onClick={() => audioInputRef.current?.click()}
            className={`h-9 px-3 rounded-[4px] text-[12px] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
              monitorSource.type === 'custom_file'
                ? 'bg-[#1A313D] border border-[#4FA3C7] text-[#F2F4F7]'
                : 'bg-[#1C2027] text-[#A1A8B3] hover:text-[#F2F4F7]'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>
              {monitorSource.type === 'custom_file' && monitorSource.fileName
                ? monitorSource.fileName
                : '音声ファイル読込'}
            </span>
          </button>
          <input
            ref={audioInputRef}
            type="file"
            accept="audio/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onSelectMonitorSource('custom_file', file);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {/* Audio Engine Restart */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[#F2F4F7]">オーディオエンジン再起動</div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5">
            現在のEQ/FXチェーン構成を保持したままDSPノードを再初期化
          </div>
        </div>
        <button
          type="button"
          onClick={handleRestart}
          className={`h-9 px-3.5 rounded-[4px] text-[12px] font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
            restartNotice
              ? 'bg-[#1A313D] border border-[#4FA3C7] text-[#4FA3C7]'
              : 'bg-[#1C2027] hover:bg-[#232730] text-[#F2F4F7]'
          }`}
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>{restartNotice ? '再初期化完了' : 'リセット'}</span>
        </button>
      </div>

      {/* App Cache Refresh */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[#F2F4F7]">アプリキャッシュ更新</div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5">
            ブラウザのキャッシュを破棄して最新ビルドを再読み込み（保存済プリセットは保持）
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refreshAppWithCachePurge()}
          className="h-9 px-3.5 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[12px] font-medium text-[#4FA3C7] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>キャッシュ更新</span>
        </button>
      </div>

      {/* Developer Mode (Removable at Release) */}
      {ENABLE_DEVELOPER_MODE && (
        <DeveloperModePanel
          enabled={devModeEnabled}
          dspEnabled={dspEnabled}
          monitorSource={monitorSource}
          selectedInputKey={devInputId}
          selectedOutputKey={devOutputId}
          onToggleEnabled={onToggleDevMode}
          onChangeInputKey={onChangeDevInputId}
          onSyncOutputKey={onSyncDevOutputId}
          onChangeOutputDevice={onChangeDevOutputDevice}
          onStartVirtualInput={onStartVirtualInput}
          onStopInput={() => onSelectMonitorSource('off')}
          onDevicesRefreshed={onRefreshEnvDevices}
        />
      )}
    </div>
  );
};
