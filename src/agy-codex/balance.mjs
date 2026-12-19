import { createHash } from 'node:crypto';

const HOUR = 3600;
const DAY = 24 * HOUR;
const SMOOTHING = 0.05;

const POSTURE_TARGETS = {
  surplus: { agy_share: 'low', agy_share_target: 40, offload_routine: true, fanout: 'allowed' },
  balanced: {
    agy_share: 'primary',
    agy_share_target: 60,
    offload_routine: false,
    fanout: 'targeted',
  },
  conserve: { agy_share: 'heavy', agy_share_target: 80, offload_routine: false, fanout: 'trim' },
  tight: { agy_share: 'heavy', agy_share_target: 95, offload_routine: false, fanout: 'pause' },
  exhausted: { agy_share: 'only', agy_share_target: 100, offload_routine: false, fanout: 'pause' },
  unknown: {
    agy_share: 'primary',
    agy_share_target: 60,
    offload_routine: false,
    fanout: 'targeted',
  },
};

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function windowPosture(window, paceRatio) {
  const { remaining_percent: remaining, used_percent: used, resets_in_seconds: left } = window;
  if (remaining === 0) return 'exhausted';
  const nearFinalReset = left !== null && left <= 6 * HOUR && remaining >= 8;
  if ((remaining <= 15 && !nearFinalReset) || (remaining <= 35 && paceRatio >= 1.6)) {
    return 'tight';
  }
  if (remaining <= 25 || (used >= 15 && paceRatio >= 1.2)) return 'conserve';
  const nearReset = left !== null && left <= 36 * HOUR && remaining >= 20;
  if (nearReset || (remaining >= 50 && paceRatio <= 0.8)) return 'surplus';
  return 'balanced';
}

function agyShortPosture(window, ratio) {
  const { remaining_percent: remaining, resets_in_seconds: left } = window;
  if (remaining === 0) return 'exhausted';
  if (remaining <= 15 && !(left <= 1800 && remaining >= 8)) return 'tight';
  if (remaining <= 30 || ratio >= 1.3) return 'conserve';
  return remaining >= 60 && ratio <= 0.85 ? 'surplus' : 'balanced';
}

function untimedPacing(window, agy) {
  const long = Number.isFinite(window?.window_minutes) && window.window_minutes >= 1440;
  const idle = agy && window?.remaining_percent === 100 && window.resets_in_seconds === null;
  let status = 'unknown';
  if (!window?.expired && window?.remaining_percent === 0) status = 'exhausted';
  if (!window?.expired && idle) status = 'surplus';
  return {
    status,
    elapsed_percent: null,
    headroom_vs_pace: null,
    pace_ratio: null,
    remaining_days: null,
    daily_budget_percent: null,
    long_window: long && status !== 'unknown',
  };
}

export function computeWindowPacing(window, { agy = false } = {}) {
  if (
    !window ||
    window.expired ||
    !Number.isFinite(window.window_minutes) ||
    window.window_minutes <= 0 ||
    !Number.isFinite(window.resets_in_seconds)
  ) {
    return untimedPacing(window, agy);
  }
  const durationSec = window.window_minutes * 60;
  const left = clamp(window.resets_in_seconds, 0, durationSec);
  const elapsedFraction = clamp(1 - left / durationSec, 0, 1);
  const usedFraction = clamp(window.used_percent / 100, 0, 1);
  const paceRatio = round2((usedFraction + SMOOTHING) / (elapsedFraction + SMOOTHING));
  const longWindow = window.window_minutes >= 1440;
  const remainingDays = longWindow ? round2(left / DAY) : null;
  const dailyBudget =
    longWindow && left > 0 ? round1(Math.min(100, (window.remaining_percent * DAY) / left)) : null;
  const elapsed = round1(elapsedFraction * 100);
  const classify = agy && window.window_minutes === 300 ? agyShortPosture : windowPosture;
  return {
    status: classify(window, paceRatio),
    elapsed_percent: elapsed,
    headroom_vs_pace: longWindow ? round1(elapsed - window.used_percent) : null,
    pace_ratio: paceRatio,
    remaining_days: remainingDays,
    daily_budget_percent: dailyBudget,
    long_window: longWindow,
  };
}

export function isConstrained(row) {
  return !row.expired && ['tight', 'exhausted'].includes(row.pacing.status);
}

function chooseSplit(codex, agy, delta) {
  if (codex === 'unknown') {
    if (agy === 'exhausted') {
      return [0, 'codex_only', 'AGY quota exhausted (Codex quota unavailable).'];
    }
    if (agy === 'tight') return [5, 'codex_lean', 'AGY quota tight (Codex quota unavailable).'];
    return null;
  }
  const codexLimited = codex === 'tight' || codex === 'exhausted';
  if (codexLimited && (agy === 'tight' || agy === 'exhausted')) {
    return [null, 'conserve_both', 'Both quotas are constrained. Pause fan-out.'];
  }
  if (codex === 'exhausted') return [100, 'agy_only', 'Codex quota exhausted.'];
  if (codex === 'tight') return [95, 'agy_lean', 'Codex quota tight.'];
  if (agy === 'exhausted') return [0, 'codex_only', 'AGY quota exhausted.'];
  if (agy === 'tight') return [5, 'codex_lean', 'AGY quota tight.'];
  if (delta === null) return null;
  const bias = delta >= 5 ? 'codex_lean' : delta <= -5 ? 'agy_lean' : 'even';
  return [clamp(Math.round(60 - 2 * delta), 20, 90), bias, 'Weekly headroom relative to pace.'];
}

function shareLabel(target) {
  if (target === null) return 'pause';
  if (target === 0) return 'none';
  if (target === 100) return 'only';
  if (target >= 80) return 'heavy';
  return target >= 50 ? 'primary' : 'low';
}

function distribution(base, balance) {
  const { agy_share_target: target, reason } = balance;
  const agy_share_note = target === null ? reason : 'Advisory routing target. ' + reason;
  if (balance.mode === 'single_side') return { ...base, agy_share_note, balance };
  return {
    agy_share: shareLabel(target),
    agy_share_target: target,
    agy_share_note,
    offload_routine: balance.bias === 'codex_lean' || balance.bias === 'codex_only',
    fanout: target === null ? 'pause' : base.fanout,
    balance,
  };
}

export function balanceTargets(pacing, agy) {
  const { posture, headroom_vs_pace: codexHeadroom = null } = pacing;
  const base = POSTURE_TARGETS[posture] ?? POSTURE_TARGETS.unknown;
  const windows = agy?.ok ? agy.windows.filter((w) => !w.expired) : [];
  const active = windows.length > 0 && (!agy.stale || windows.some(isConstrained));
  const weekly = active ? windows.find((w) => w.slot === 'weekly') : null;
  const agyHeadroom = weekly?.pacing.headroom_vs_pace ?? null;
  const delta =
    codexHeadroom !== null && agyHeadroom !== null ? round1(codexHeadroom - agyHeadroom) : null;
  const statuses = windows.map((w) => w.pacing.status);
  const pressure = statuses.includes('exhausted')
    ? 'exhausted'
    : statuses.find((s) => s === 'tight');
  const split = active && chooseSplit(posture, pressure, delta);
  const [target, bias, reason] = split || [
    base.agy_share_target,
    'single_side',
    active ? 'Weekly comparison unavailable.' : 'Using Codex pacing alone.',
  ];
  const balance = {
    mode: split ? 'dual_side' : 'single_side',
    group: agy?.group ?? null,
    agy_share_target: target,
    bias,
    codex_headroom: codexHeadroom,
    agy_headroom: agyHeadroom,
    delta,
    reason,
  };
  return distribution(base, balance);
}

export function bothConstrainedAlert(agy, pacing) {
  const epochs = [
    pacing.resets_at_epoch,
    ...agy.windows.filter(isConstrained).map((w) => w.resets_at_epoch),
  ];
  const resets = [...new Set(epochs.filter(Number.isFinite).map(Math.trunc))].sort((a, b) => a - b);
  const key = agy.group + '-' + (resets.join('-') || 'unknown');
  const prefix = 'quota:both_constrained:';
  const alertId =
    prefix +
    (prefix.length + key.length <= 120 ? key : createHash('sha256').update(key).digest('hex'));
  return {
    alert_id: alertId,
    kind: 'both_constrained',
    reason: 'Codex and AGY (' + agy.group + ') are both tight or exhausted.',
    suggested_action: 'Pause parallel work and ask whether to wait for a reset or reduce scope.',
    choices: ['wait_for_reset', 'reduce_scope'],
    ack_command: 'agy-codex quota --ack ' + alertId,
  };
}
