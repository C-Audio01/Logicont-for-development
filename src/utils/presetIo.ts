import type {
  EqBand,
  EqPreset,
  FxModuleState,
  FxPreset,
  PresetTargetChannel,
} from '../types/dsp';
import {
  clamp,
  MAX_FREQ_HZ,
  MAX_GAIN_DB,
  MAX_PREGAIN_DB,
  MAX_Q,
  MIN_FREQ_HZ,
  MIN_GAIN_DB,
  MIN_PREGAIN_DB,
  MIN_Q,
} from '../audio/biquadMath';

export function downloadTextFile(filename: string, textContent: string): void {
  const safeBase = filename
    .replace(/\.json$/i, '')
    .replace(/\.txt$/i, '')
    .replace(/[^a-zA-Z0-9_\-.\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FAF]+/g, '_');
  const blob = new Blob([textContent], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${safeBase || 'preset'}.txt`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function formatNumberClean(val: number, maxDecimals = 4): string {
  return Number(val.toFixed(maxDecimals)).toString();
}

function serializeFilterLines(bands: EqBand[]): string[] {
  return bands.map((b, idx) => {
    const fc = formatNumberClean(b.freqHz, 2);
    const gain = formatNumberClean(b.gainDb, 2);
    const q = formatNumberClean(b.q, 3);
    return `Filter ${idx + 1}: ON PK Fc ${fc} Hz Gain ${gain} dB Q ${q}`;
  });
}

export function serializeEqPresetToTxt(preset: EqPreset, includeHeader = true): string {
  const lines: string[] = [];
  if (includeHeader) {
    lines.push(`# Preset: ${preset.name}`);
    lines.push(`# Category: ${preset.category}`);
    if (preset.isFavorite) lines.push('# Favorite: true');
  }

  const preampLine = `Preamp: ${formatNumberClean(preset.preGainDb, 4)} dB`;

  if (preset.targetChannel === 'L') {
    lines.push('Channel:L');
    lines.push(preampLine);
    lines.push(...serializeFilterLines(preset.bandsL));
  } else if (preset.targetChannel === 'R') {
    lines.push('Channel:R');
    lines.push(preampLine);
    lines.push(...serializeFilterLines(preset.bandsR ?? preset.bandsL));
  } else if (preset.bandsR !== null) {
    lines.push('Channel:L');
    lines.push(preampLine);
    lines.push(...serializeFilterLines(preset.bandsL));
    lines.push('Channel:R');
    lines.push(preampLine);
    lines.push(...serializeFilterLines(preset.bandsR));
  } else {
    lines.push('Channel:L+R');
    lines.push(preampLine);
    lines.push(...serializeFilterLines(preset.bandsL));
  }

  return lines.join('\n') + '\n';
}

export function serializeFxPresetToTxt(preset: FxPreset, includeHeader = true): string {
  const lines: string[] = [];
  if (includeHeader) {
    lines.push(`# FX Preset: ${preset.name}`);
    lines.push(`# Category: ${preset.category}`);
    if (preset.isFavorite) lines.push('# Favorite: true');
  }

  for (const mod of preset.modules) {
    const paramParts = Object.entries(mod.params).map(
      ([k, v]) => `${k}=${formatNumberClean(v, 3)}`
    );
    const parts = [
      mod.type,
      `state=${mod.enabled ? 'ON' : 'OFF'}`,
      `lock=${mod.locked ? 'LOCKED' : 'UNLOCK'}`,
      `expanded=${mod.expanded ? '1' : '0'}`,
      ...paramParts,
    ];
    lines.push(`FX: ${parts.join(' | ')}`);
  }

  if (preset.modules.length === 0) {
    lines.push('FX: NONE');
  }

  return lines.join('\n') + '\n';
}

export function serializeBundleToTxt(
  eqPresets: EqPreset[],
  fxPresets: FxPreset[]
): string {
  const sections: string[] = [
    '# AcousticDSP Preset Bundle (Equalizer APO / Text Format)',
    `# Exported: ${new Date().toISOString()}`,
    '',
  ];

  for (const eq of eqPresets) {
    sections.push('# === EQ PRESET ===');
    sections.push(serializeEqPresetToTxt(eq, true).trimEnd());
    sections.push('');
  }

  for (const fx of fxPresets) {
    sections.push('# === FX PRESET ===');
    sections.push(serializeFxPresetToTxt(fx, true).trimEnd());
    sections.push('');
  }

  return sections.join('\n');
}

function parseFilterLine(line: string, index: number): EqBand | null {
  // Matches Equalizer APO lines like:
  // Filter 1: ON PK Fc 20 Hz Gain 6.2 dB Q 0.6
  // Filter 2: OFF PK Fc 100 Hz Gain -2 dB Q 1.4
  const filterMatch = line.match(
    /^Filter\s+\d*\s*:\s*(ON|OFF)\s+([A-Z]+)\s+Fc\s+([+-]?\d+(?:\.\d+)?)\s*Hz(?:\s+Gain\s+([+-]?\d+(?:\.\d+)?)\s*dB)?(?:\s+Q\s+([+-]?\d+(?:\.\d+)?))?/i
  );
  if (!filterMatch) return null;

  const isOn = filterMatch[1].toUpperCase() === 'ON';
  const freqHz = clamp(parseFloat(filterMatch[3]), MIN_FREQ_HZ, MAX_FREQ_HZ);
  const rawGain = filterMatch[4] !== undefined ? parseFloat(filterMatch[4]) : 0;
  const gainDb = isOn ? clamp(rawGain, MIN_GAIN_DB, MAX_GAIN_DB) : 0;
  const q = filterMatch[5] !== undefined ? clamp(parseFloat(filterMatch[5]), MIN_Q, MAX_Q) : 1.41;

  if (!Number.isFinite(freqHz) || !Number.isFinite(gainDb) || !Number.isFinite(q)) {
    return null;
  }

  return {
    id: `b${index + 1}`,
    freqHz,
    gainDb,
    q,
  };
}

function parseSingleEqBlock(lines: string[], fallbackName: string): EqPreset | null {
  let name = fallbackName;
  let category: 'Stock' | 'Custom' = 'Custom';
  let isFavorite = false;
  let preGainDb = 0;

  let activeCh: 'L+R' | 'L' | 'R' = 'L+R';
  let sawChannelDirective = false;
  let sawL = false;
  let sawR = false;
  let sawLR = false;

  const bandsCommon: EqBand[] = [];
  const bandsL: EqBand[] = [];
  const bandsR: EqBand[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const presetNameMatch = line.match(/^#\s*Preset\s*:\s*(.+)$/i);
    if (presetNameMatch) {
      name = presetNameMatch[1].trim() || fallbackName;
      continue;
    }

    const catMatch = line.match(/^#\s*Category\s*:\s*(Stock|Custom)$/i);
    if (catMatch) {
      category = catMatch[1].toLowerCase() === 'stock' ? 'Stock' : 'Custom';
      continue;
    }

    const favMatch = line.match(/^#\s*Favorite\s*:\s*(true|false)$/i);
    if (favMatch) {
      isFavorite = favMatch[1].toLowerCase() === 'true';
      continue;
    }

    if (line.startsWith('#')) continue;

    const chMatch = line.match(/^Channel\s*:\s*(.+)$/i);
    if (chMatch) {
      const val = chMatch[1].trim().toUpperCase().replace(/\s+/g, '');
      sawChannelDirective = true;
      if (val === 'L' || val === 'LEFT' || val === '1') {
        activeCh = 'L';
        sawL = true;
      } else if (val === 'R' || val === 'RIGHT' || val === '2') {
        activeCh = 'R';
        sawR = true;
      } else {
        activeCh = 'L+R';
        sawLR = true;
      }
      continue;
    }

    const preampMatch = line.match(/^Preamp\s*:\s*([+-]?\d+(?:\.\d+)?)\s*dB/i);
    if (preampMatch) {
      const val = parseFloat(preampMatch[1]);
      if (Number.isFinite(val)) {
        preGainDb = clamp(val, MIN_PREGAIN_DB, MAX_PREGAIN_DB);
      }
      continue;
    }

    const targetArr =
      activeCh === 'L' ? bandsL : activeCh === 'R' ? bandsR : bandsCommon;
    const parsedBand = parseFilterLine(line, targetArr.length);
    if (parsedBand) {
      targetArr.push(parsedBand);
    }
  }

  const totalCount = bandsCommon.length + bandsL.length + bandsR.length;
  if (totalCount === 0) return null;

  let targetChannel: PresetTargetChannel = 'L+R';
  let finalL: EqBand[] = [];
  let finalR: EqBand[] | null = null;

  if (sawL && sawR) {
    targetChannel = 'L/R';
    finalL = bandsL;
    finalR = bandsR;
  } else if (sawL && !sawR && !sawLR) {
    targetChannel = 'L';
    finalL = bandsL;
    finalR = null;
  } else if (sawR && !sawL && !sawLR) {
    targetChannel = 'R';
    finalL = bandsR;
    finalR = bandsR;
  } else {
    targetChannel = 'L+R';
    finalL = bandsCommon.length > 0 ? bandsCommon : bandsL.length > 0 ? bandsL : bandsR;
    finalR = null;
    if (sawChannelDirective && finalL.length === 0) return null;
  }

  return {
    id: `eq_import_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name,
    category,
    isFavorite,
    lastUsedEpochMs: Date.now(),
    preGainDb: Number(preGainDb.toFixed(4)),
    targetChannel,
    bandsL: finalL,
    bandsR: finalR,
  };
}

function parseSingleFxBlock(lines: string[], fallbackName: string): FxPreset | null {
  let name = fallbackName;
  let category: 'Stock' | 'Custom' = 'Custom';
  let isFavorite = false;
  let sawFxLine = false;
  const modules: FxModuleState[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const nameMatch = line.match(/^#\s*FX\s*Preset\s*:\s*(.+)$/i);
    if (nameMatch) {
      name = nameMatch[1].trim() || fallbackName;
      continue;
    }

    const catMatch = line.match(/^#\s*Category\s*:\s*(Stock|Custom)$/i);
    if (catMatch) {
      category = catMatch[1].toLowerCase() === 'stock' ? 'Stock' : 'Custom';
      continue;
    }

    const favMatch = line.match(/^#\s*Favorite\s*:\s*(true|false)$/i);
    if (favMatch) {
      isFavorite = favMatch[1].toLowerCase() === 'true';
      continue;
    }

    if (line.startsWith('#')) continue;

    const fxMatch = line.match(/^FX\s*:\s*(.+)$/i);
    if (fxMatch) {
      sawFxLine = true;
      const body = fxMatch[1].trim();
      if (body.toUpperCase() === 'NONE') continue;

      const segments = body.split('|').map((s) => s.trim()).filter(Boolean);
      if (segments.length === 0) continue;

      const type = segments[0];
      let enabled = true;
      let locked = false;
      let expanded = false;
      const params: Record<string, number> = {};

      for (let i = 1; i < segments.length; i++) {
        const eqIdx = segments[i].indexOf('=');
        if (eqIdx < 0) continue;
        const k = segments[i].slice(0, eqIdx).trim();
        const v = segments[i].slice(eqIdx + 1).trim();
        if (k === 'state') {
          enabled = v.toUpperCase() !== 'OFF';
        } else if (k === 'lock') {
          locked = v.toUpperCase() === 'LOCKED';
        } else if (k === 'expanded') {
          expanded = v === '1' || v.toLowerCase() === 'true';
        } else {
          const num = parseFloat(v);
          if (Number.isFinite(num)) {
            params[k] = num;
          }
        }
      }

      modules.push({
        id: `fx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type,
        enabled,
        locked,
        expanded,
        params,
      });
    }
  }

  if (!sawFxLine) return null;

  return {
    id: `fx_import_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name,
    category,
    isFavorite,
    lastUsedEpochMs: Date.now(),
    modules,
  };
}

export interface ParsedImportResult {
  eqPresets: EqPreset[];
  fxPresets: FxPreset[];
}

export function parseImportedPresetTxt(text: string, filename: string): ParsedImportResult {
  const baseName = filename.replace(/\.[^/.]+$/, '').trim() || 'Imported Preset';
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  const hasBundleMarkers = lines.some((l) =>
    /^#\s*===\s*(EQ|FX)\s*PRESET\s*===/i.test(l.trim())
  );

  const eqPresets: EqPreset[] = [];
  const fxPresets: FxPreset[] = [];

  if (hasBundleMarkers) {
    let currentKind: 'eq' | 'fx' | null = null;
    let buffer: string[] = [];

    const flush = () => {
      if (currentKind === 'eq' && buffer.length > 0) {
        const parsed = parseSingleEqBlock(buffer, baseName);
        if (parsed) eqPresets.push(parsed);
      } else if (currentKind === 'fx' && buffer.length > 0) {
        const parsed = parseSingleFxBlock(buffer, baseName);
        if (parsed) fxPresets.push(parsed);
      }
      buffer = [];
    };

    for (const line of lines) {
      const trimmed = line.trim();
      if (/^#\s*===\s*EQ\s*PRESET\s*===/i.test(trimmed)) {
        flush();
        currentKind = 'eq';
      } else if (/^#\s*===\s*FX\s*PRESET\s*===/i.test(trimmed)) {
        flush();
        currentKind = 'fx';
      } else {
        buffer.push(line);
      }
    }
    flush();
  } else {
    const eq = parseSingleEqBlock(lines, baseName);
    if (eq) eqPresets.push(eq);

    const fx = parseSingleFxBlock(lines, baseName);
    if (fx) fxPresets.push(fx);
  }

  if (eqPresets.length === 0 && fxPresets.length === 0) {
    throw new Error('有効なテキストプリセット形式（Preamp / Filter / Channel / FX）が見つかりません。');
  }

  return { eqPresets, fxPresets };
}
