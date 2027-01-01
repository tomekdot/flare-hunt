// Full-moon seasons. A season starts at the exact UTC instant of a Full Moon
// and ends at the next Full Moon. The instants come from the bundled NASA
// 2001-2100 table (src/moon-data.js), not from a runtime fetch.
import { FULL_MOON_MINUTES } from './moon-data.js';

const MEAN_SYNODIC_MINUTES = 29.530588853 * 24 * 60;

function isoDate(epochSeconds) {
  return new Date(epochSeconds * 1000).toISOString().slice(0, 10);
}

// Season containing `nowSec` (defaults to the current time). The interval is
// [startSec, endSec): claims at the Full Moon instant belong to the new season.
export function moonSeasonAt(nowSec = Math.floor(Date.now() / 1000)) {
  const nowMin = Math.floor(nowSec / 60);
  let lo = 0;
  let hi = FULL_MOON_MINUTES.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (FULL_MOON_MINUTES[mid] <= nowMin) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  // The bundled table covers 2001-2100. Outside it, extrapolate one mean
  // synodic month from the nearest end rather than failing the leaderboard.
  let startMin;
  let endMin;
  if (idx < 0) {
    startMin = FULL_MOON_MINUTES[0] - MEAN_SYNODIC_MINUTES;
    endMin = FULL_MOON_MINUTES[0];
  } else if (idx >= FULL_MOON_MINUTES.length - 1) {
    startMin = FULL_MOON_MINUTES[FULL_MOON_MINUTES.length - 1];
    endMin = Math.round(startMin + MEAN_SYNODIC_MINUTES);
  } else {
    startMin = FULL_MOON_MINUTES[idx];
    endMin = FULL_MOON_MINUTES[idx + 1];
  }

  const startSec = startMin * 60;
  const endSec = endMin * 60;
  return {
    kind: 'full-moon',
    index: idx,
    startSec,
    endSec,
    label: isoDate(startSec),
    startDate: isoDate(startSec),
    endDate: isoDate(endSec),
    nextFullMoonSec: endSec
  };
}
