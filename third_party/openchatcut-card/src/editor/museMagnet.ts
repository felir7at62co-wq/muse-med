// Muse: the magnetic main track. With `state.museMagnet` set, the clips of its track always follow one another from frame 0, in the
// order of their start frames: a gap left by a delete or a trim closes, and a clip that grows pushes the clips after it. With `linked`
// on, the clips of the other tracks that start inside a main clip move with it, except on the tracks named in `fixed` (the music, laid
// over the whole episode). A linked clip that would land on another clip of its track stays where it was.
import type { TrackId } from './trackTypes';

/** What the magnet reads of a clip. */
export interface MagnetItem {
  readonly id: string;
  readonly track: TrackId;
  readonly startFrame: number;
  readonly durationInFrames: number;
}

/** What the magnet reads of a timeline. */
export interface MagnetTimeline<I extends MagnetItem> {
  readonly items: readonly I[];
  readonly museMagnet?: MuseMagnet;
}

/** The magnetic main track of a timeline. */
export interface MuseMagnet {
  readonly track: TrackId;
  readonly linked: boolean;
  /** Tracks whose clips never move with the main track. */
  readonly fixed?: readonly TrackId[];
}

const endOf = (item: Pick<MagnetItem, 'startFrame' | 'durationInFrames'>): number => item.startFrame + item.durationInFrames;

/**
 * The main track's clips in play order: by start frame, a tie kept in the order they had before.
 * @param items - The clips of the timeline.
 * @param track - The main track.
 * @param before - The clips before the change, for ties.
 * @returns The main track's clips, in order.
 */
export function mainOrder<I extends MagnetItem>(items: readonly I[], track: TrackId, before: readonly MagnetItem[] = items): I[] {
  const rank = new Map(before.map((item, index) => [item.id, index]));
  return items.filter((item) => item.track === track)
    .toSorted((a, b) => a.startFrame - b.startFrame || (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
}

/**
 * Where each clip of a play order starts once they follow one another from frame 0.
 * @param ordered - The clips, in play order.
 * @returns The start frame of each clip by id.
 */
export function packedStarts(ordered: readonly Pick<MagnetItem, 'id' | 'durationInFrames'>[]): Map<string, number> {
  const starts = new Map<string, number>();
  let at = 0;
  for (const item of ordered) { starts.set(item.id, at); at += item.durationInFrames; }
  return starts;
}

function overlapsOnTrack(items: readonly MagnetItem[], item: MagnetItem): boolean {
  return items.some((other) => other.id !== item.id && other.track === item.track
    && other.startFrame < endOf(item) && item.startFrame < endOf(other));
}

/**
 * The timeline after a change, with the main track closed up and, when linked, the clips riding on its clips moved with them.
 * @param before - The timeline before the change.
 * @param after - The timeline the change made.
 * @returns `after` itself when nothing moves; otherwise a new timeline.
 */
export function magnetize<I extends MagnetItem, T extends MagnetTimeline<I>>(before: MagnetTimeline<MagnetItem>, after: T): T {
  const magnet = after.museMagnet;
  if (magnet === undefined) return after;
  const starts = packedStarts(mainOrder(after.items, magnet.track, before.items));
  let items: I[] = after.items.map((item) => {
    const start = starts.get(item.id);
    return start === undefined || start === item.startFrame ? item : { ...item, startFrame: start };
  });
  if (magnet.linked) {
    const fixed = new Set([magnet.track, ...(magnet.fixed ?? [])]);
    const was = new Map(before.items.map((item) => [item.id, item]));
    const shifts = before.items.filter((item) => item.track === magnet.track && starts.has(item.id)).flatMap((main) => {
      const delta = (starts.get(main.id) ?? main.startFrame) - main.startFrame;
      return delta === 0 ? [] : [{ from: main.startFrame, to: endOf(main), delta }];
    });
    if (shifts.length > 0) {
      const moved = new Map<string, number>();
      for (const item of items) {
        const old = was.get(item.id);
        // Only a clip the change left where it was rides along; one the change itself moved is where the person put it.
        if (fixed.has(item.track) || old === undefined || old.startFrame !== item.startFrame || old.track !== item.track) continue;
        const shift = shifts.find((span) => old.startFrame >= span.from && old.startFrame < span.to);
        if (shift !== undefined) moved.set(item.id, Math.max(0, old.startFrame + shift.delta));
      }
      if (moved.size > 0) {
        const shifted = items.map((item) => { const start = moved.get(item.id); return start === undefined ? item : { ...item, startFrame: start }; });
        items = shifted.map((item) => (moved.has(item.id) && overlapsOnTrack(shifted, item) ? (items.find((kept) => kept.id === item.id) ?? item) : item));
      }
    }
  }
  return items.every((item, index) => item === after.items[index]) ? after : { ...after, items };
}

/** What the plan reads of a drag on the timeline. */
export interface MagnetDrag {
  readonly id: string;
  readonly mode: 'move' | 'trim-left' | 'trim-right' | 'slip';
  readonly baseStart: number;
  readonly baseDur: number;
  readonly baseTrack: TrackId;
  readonly deltaF: number;
}

/**
 * Where the main track's clips sit while a drag on the magnetic main track is under way, and where they land. A moved clip (or the
 * selected main clips, as one block) goes past every other clip whose middle its leading edge has passed, and the others make way;
 * a trimmed clip keeps its start, and the clips after it follow its new end.
 * @param state - The timeline.
 * @param drag - The drag under way.
 * @param selected - The clips the drag moves.
 * @returns The start frame of every main clip by id, or null when the drag is not on the magnetic main track.
 */
export function museMagnetPlan(state: MagnetTimeline<MagnetItem>, drag: MagnetDrag, selected: readonly string[]): Map<string, number> | null {
  const track = state.museMagnet?.track;
  if (track === undefined || drag.baseTrack !== track || drag.mode === 'slip') return null;
  const order = mainOrder(state.items, track);
  if (drag.mode === 'move') {
    const moving = order.filter((item) => item.id === drag.id || selected.includes(item.id));
    const others = order.filter((item) => !moving.includes(item));
    // The leading edge decides: moving left, the clip's start passes the middle of a clip; moving right, its end does.
    const edge = drag.baseStart + drag.deltaF + (drag.deltaF < 0 ? 0 : drag.baseDur);
    const at = others.filter((item) => item.startFrame + item.durationInFrames / 2 < edge).length;
    return packedStarts([...others.slice(0, at), ...moving, ...others.slice(at)]);
  }
  const grown = drag.mode === 'trim-left' ? drag.baseDur - drag.deltaF : drag.baseDur + drag.deltaF;
  return packedStarts(order.map((item) => (item.id === drag.id ? { id: item.id, durationInFrames: Math.max(1, grown) } : item)));
}
