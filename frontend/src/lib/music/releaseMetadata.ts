export function getBeatsPerBar(timeSignature?: string | null): number {
  const cleaned = (timeSignature || '4/4').trim();
  if (cleaned === '3/4') return 3;
  if (cleaned === '6/8') return 6;
  if (cleaned === '2/4') return 2;
  const parsed = Number.parseInt(cleaned.split('/')[0] || '4', 10);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 12 ? parsed : 4;
}

export function estimateReleaseDurationSec(release: {
  bpm?: number | null;
  total_bars?: number | null;
  time_signature?: string | null;
  duration_sec?: number | null;
}): number {
  if (
    typeof release.duration_sec === 'number' &&
    Number.isFinite(release.duration_sec) &&
    release.duration_sec > 0
  ) {
    return release.duration_sec;
  }
  const bpm = release.bpm ?? 0;
  const totalBars = release.total_bars ?? 0;
  if (Number.isFinite(bpm) && bpm > 0 && Number.isFinite(totalBars) && totalBars > 0) {
    const clampedBpm = Math.max(40, Math.min(220, bpm));
    const beatsPerBar = getBeatsPerBar(release.time_signature);
    return Math.min(360, (totalBars * beatsPerBar * 60) / clampedBpm);
  }
  return 0;
}
