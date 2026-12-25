import { modelKind, type AIModel } from './models';
import type { Attachment, Parameters, VideoMode } from './options';
import { object } from './responses';

export interface CostEstimate {
  minUsd: number;
  maxUsd: number;
  exact: boolean;
  unit?: 'hour' | 'min' | 's';
}

const IMAGE_2_RATES: Record<string, Record<string, number>> = {
  low: { '1k': 0.04, '1.5k': 0.05, '2k': 0.06 },
  medium: { '1k': 0.06, '1.5k': 0.07, '2k': 0.08 },
};

export function estimateCost(
  model: AIModel,
  prompt: string,
  parameters: Parameters,
  files: Attachment[],
  mode: VideoMode = 'text',
  historyChars = 0,
): CostEstimate {
  const kind = modelKind(model);

  if (kind === 'image') {
    const n = Math.max(1, Number(parameters.n ?? 1));
    if (model.id === 'grok-imagine-image-2.0') {
      const quality = parameters.quality === 'low' || parameters.quality === 'medium'
        ? parameters.quality
        : files.length > 0 ? 'medium' : 'low';
      const resolution = String(parameters.resolution ?? '1k');
      const perImage = IMAGE_2_RATES[quality]?.[resolution] ?? 0.04;
      const total = perImage * n + 0.01 * files.length;
      return { minUsd: total, maxUsd: total, exact: true };
    }
    const total = 0.02 * n + 0.002 * files.length;
    return { minUsd: total, maxUsd: total, exact: true };
  }

  if (kind === 'video') {
    const duration = Math.max(1, Number(parameters.duration ?? 8));
    const resolution = String(parameters.resolution ?? '480p');
    if (model.id === 'grok-imagine-video-1.5') {
      const perSec = resolution === '1080p' ? 0.25 : resolution === '720p' ? 0.14 : 0.08;
      const total = perSec * duration + 0.01 * files.length;
      return { minUsd: total, maxUsd: total, exact: true };
    }
    if (model.id === 'grok-imagine-video-1.5-lite') {
      const perSec = resolution === '1080p' ? 0.14 : resolution === '720p' ? 0.03 : 0.02;
      const total = perSec * duration + 0.01 * files.length;
      return { minUsd: total, maxUsd: total, exact: true };
    }
    if (mode === 'edit') {
      const srcDur = files[0]?.duration ?? 0;
      if (srcDur > 0) {
        return { minUsd: (0.01 + 0.05) * srcDur, maxUsd: (0.01 + 0.07) * srcDur, exact: false };
      }
      return { minUsd: 0.05, maxUsd: 0.07, exact: false, unit: 's' };
    }
    if (mode === 'extend') {
      const srcDur = files[0]?.duration ?? 0;
      return {
        minUsd: 0.01 * srcDur + 0.05 * duration,
        maxUsd: 0.01 * srcDur + 0.07 * duration,
        exact: false,
      };
    }
    const perSec = resolution === '720p' ? 0.07 : 0.05;
    const total = perSec * duration + 0.002 * files.length;
    return { minUsd: total, maxUsd: total, exact: true };
  }

  if (kind === 'tts') {
    const chars = [...prompt].length;
    const total = chars * 0.000015;
    return { minUsd: total, maxUsd: total, exact: true };
  }

  if (kind === 'stt') {
    const perHour = parameters.redact ? 0.15 : 0.10;
    return { minUsd: perHour, maxUsd: perHour, exact: false, unit: 'hour' };
  }

  if (kind === 'realtime') {
    return { minUsd: 0.08, maxUsd: 0.08, exact: false, unit: 'min' };
  }

  // Chat / reasoning models: estimate input token cost (~4 chars/token) as baseline; output/reasoning/search add at runtime.
  const textChars = historyChars + prompt.length + String(parameters.instructions ?? '').length;
  const estInputTokens = textChars > 0 ? Math.max(1, Math.ceil(textChars / 4)) : 0;
  // Requests reaching 200k prompt tokens are billed at twice the rate for every token.
  const promptRate = (model.pricing?.prompt ?? 2.0) * (estInputTokens >= 200_000 ? 2 : 1);
  const minUsd = (estInputTokens / 1_000_000) * promptRate;
  return { minUsd, maxUsd: minUsd, exact: false };
}

export function extractActualUsd(metadata: unknown): number | null {
  const meta = object(metadata);
  const usage = meta.usage !== undefined ? object(meta.usage) : meta;
  const ticks = usage.cost_in_usd_ticks;
  if (typeof ticks === 'number' && Number.isFinite(ticks) && ticks >= 0) {
    return ticks / 10_000_000_000;
  }
  return null;
}

export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '$0.00';
  if (amount < 0.0001) return '<$0.0001';
  const fixed = amount.toFixed(4).replace(/(\.\d{2,}?)0+$/, '$1');
  return `$${fixed}`;
}
