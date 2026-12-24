import type { Frame, ObjectMotion, Performer, Position, ProjectDocument, TransitionSegment } from '../types';
import { PRESET_SHAPES } from '../constants';
import { getEffectivelyLockedPerformerIds } from '../utils/performer-locking';
import { migratePropAnchor } from '../utils/prop-pivot';
import {
  createTransitionId,
  evaluateSceneStateAtTime,
  findTransitionSegment,
  getSortedFrames,
} from '../utils/transitions';
import { moveActors } from './editor-model';

export function changeFrame(doc: ProjectDocument, id: string, patch: Partial<Frame>): ProjectDocument {
  return { ...doc, frames: doc.frames.map((f) => (f.id === id ? { ...f, ...patch } : f)) };
}

// 改变入场时间时整体平移后续队形，音频标记留在原来的拍点。
export function shiftStart(doc: ProjectDocument, id: string, ms: number): ProjectDocument {
  const frames = getSortedFrames(doc.frames);
  const index = frames.findIndex((f) => f.id === id);
  if (index < 0 || !Number.isFinite(ms)) return doc;
  const previous = frames[index - 1];
  const min = previous ? previous.startTime + previous.duration : 0;
  const start = Math.max(min, Math.round(ms));
  const delta = start - frames[index].startTime;
  if (!delta) return doc;
  return {
    ...doc,
    frames: frames.map((f, i) => (i < index ? f : { ...f, startTime: f.startTime + delta })),
    transitions: doc.transitions?.map((t) =>
      t.toFrameId === id && t.fromFrameId === previous?.id && t.duration != null
        ? { ...t, duration: Math.min(t.duration, start - min) }
        : t
    ),
  };
}

// 交换队形时，保留时间槽之间的间隔，删除端点不再相邻的旧路径。
export function reorderFormation(doc: ProjectDocument, id: string, direction: -1 | 1): ProjectDocument {
  const frames = getSortedFrames(doc.frames);
  const i = frames.findIndex((f) => f.id === id);
  if (i < 0 || !frames[i + direction]) return doc;
  const first = Math.min(i, i + direction);
  const a = frames[first],
    b = frames[first + 1];
  frames[first] = { ...b, startTime: a.startTime };
  frames[first + 1] = { ...a, startTime: b.startTime - a.duration + b.duration };
  const edges = new Map(frames.map((f, index) => [f.id, frames[index + 1]?.id]));
  return {
    ...doc,
    frames,
    transitions: doc.transitions?.filter((t) => edges.get(t.fromFrameId) === t.toFrameId),
  };
}

export function editTransition(
  doc: ProjectDocument,
  from: Frame,
  to: Frame,
  patch: { duration?: number; actorId?: string; motion?: ObjectMotion | null }
): ProjectDocument {
  const gap = to.startTime - from.startTime - from.duration;
  if (gap <= 0) return doc;
  const current = findTransitionSegment(doc.transitions ?? [], from.id, to.id);
  const transition: TransitionSegment = current
    ? { ...current }
    : {
        id: createTransitionId(from.id, to.id),
        fromFrameId: from.id,
        toFrameId: to.id,
        objectMotions: {},
      };
  if ('duration' in patch)
    transition.duration =
      patch.duration == null ? undefined : Math.min(gap, Math.max(0, Math.round(patch.duration)));
  if (patch.actorId) {
    const id = patch.actorId;
    if (
      !from.positions[id] ||
      !to.positions[id] ||
      getEffectivelyLockedPerformerIds(doc.performers, doc.performerGroups).has(id)
    )
      return doc;
    transition.objectMotions = { ...transition.objectMotions };
    if (patch.motion) transition.objectMotions[id] = patch.motion;
    else delete transition.objectMotions[id];
  }
  return { ...doc, transitions: [...(doc.transitions ?? []).filter((t) => t !== current), transition] };
}

export function updateActor(
  doc: ProjectDocument,
  actor: Performer,
  patch: Partial<Performer>
): ProjectDocument {
  const next = { ...actor, ...patch };
  if (next.propCategory === 'platform' || next.type !== 'prop') next.rotationPivot = 'center';
  const oldPivot = actor.rotationPivot ?? 'center',
    newPivot = next.rotationPivot ?? 'center';
  return {
    ...doc,
    performers: doc.performers.map((p) => (p.id === actor.id ? next : p)),
    transitions:
      oldPivot === newPivot
        ? doc.transitions
        : doc.transitions?.map((t) => {
            const motion = t.objectMotions[actor.id];
            if (!motion?.controlPoints?.length) return t;
            const angle = (id: string) =>
              doc.frames.find((f) => f.id === id)?.rotations?.[actor.id] ?? actor.rotation ?? 0;
            const start = angle(t.fromFrameId),
              end = angle(t.toFrameId);
            const controlPoints = motion.controlPoints.map((point, i, points) =>
              migratePropAnchor(
                point,
                start + ((end - start) * (i + 1)) / (points.length + 1),
                next,
                oldPivot,
                newPivot,
                doc.stageConfig
              )
            );
            return { ...t, objectMotions: { ...t.objectMotions, [actor.id]: { ...motion, controlPoints } } };
          }),
    frames:
      oldPivot === newPivot
        ? doc.frames
        : doc.frames.map((frame) => {
            const pos = frame.positions[actor.id];
            if (!pos) return frame;
            const anchor = migratePropAnchor(
              pos,
              frame.rotations?.[actor.id] ?? actor.rotation ?? 0,
              actor,
              oldPivot,
              newPivot,
              doc.stageConfig
            );
            return { ...frame, positions: { ...frame.positions, [actor.id]: anchor } };
          }),
  };
}

export const shapes = {
  'Horizontal Line': '横排',
  'Vertical Line': '纵列',
  'Diagonal /': '斜线',
  'Circle (Outline)': '圆环',
  'Square (Outline)': '方框',
  'Triangle (Outline)': '三角',
  'Circle (Fill)': '圆阵',
  'Square (Fill)': '方阵',
  'Triangle (Fill)': '三角阵',
};

export function onStage(doc: ProjectDocument, frame: Frame): Performer[] {
  return doc.performers.filter(
    (p) => frame.positions[p.id] && !(p.groupId && frame.hiddenGroupIds?.includes(p.groupId))
  );
}

export function presetTargets(doc: ProjectDocument, frame: Frame, selected: string[]): Performer[] {
  const locked = getEffectivelyLockedPerformerIds(doc.performers, doc.performerGroups);
  return onStage(doc, frame).filter(
    (p) => !locked.has(p.id) && (selected.length ? selected.includes(p.id) : p.type !== 'prop')
  );
}

export function applyLayout(
  doc: ProjectDocument,
  frame: Frame,
  selected: string[],
  shape: string,
  scale: number
) {
  const targets = presetTargets(doc, frame, selected);
  if (!targets.length) return doc;
  const existing = targets.map((p) => frame.positions[p.id]);
  const xs = existing.map((p) => p.x),
    ys = existing.map((p) => p.y);
  const center = (values: number[]) => (Math.max(...values) + Math.min(...values)) / 2;
  const distribute = (values: number[], index: number) => {
    const order = values.map((value, i) => ({ value, i })).sort((a, b) => a.value - b.value);
    return (
      order[0].value +
      ((Math.max(...values) - order[0].value) * order.findIndex((item) => item.i === index)) /
        Math.max(1, order.length - 1)
    );
  };
  let coords: Position[];
  if (Object.hasOwn(shapes, shape)) {
    const raw = PRESET_SHAPES[shape](targets.length, 1);
    // 统一缩放，避免大人数预设把站位推到台外。
    const ratio =
      scale / Math.max(1, ...raw.map((p) => Math.max(Math.abs(p.x - 50), Math.abs(p.y - 50)) / 48));
    coords = raw.map((p) => ({ x: 50 + (p.x - 50) * ratio, y: 50 + (p.y - 50) * ratio }));
  } else {
    coords = existing.map(({ x, y }, i) => {
      switch (shape) {
        case '横向对齐':
          return { x, y: center(ys) };
        case '纵向对齐':
          return { x: center(xs), y };
        case '左右镜像':
          return { x: 100 - x, y };
        case '前后镜像':
          return { x, y: 100 - y };
        case '横向等距':
          return { x: distribute(xs, i), y };
        case '纵向等距':
          return { x, y: distribute(ys, i) };
        default:
          return { x, y };
      }
    });
  }
  return moveActors(
    doc,
    frame.id,
    targets.map((p, i) => ({ id: p.id, pos: coords[i] }))
  );
}

export function spacingWarnings(doc: ProjectDocument, frame: Frame, distance: number) {
  const actors = onStage(doc, frame).filter((p) => p.type !== 'prop');
  const warnings: { ids: string[]; label: string; distance: number }[] = [];
  for (let i = 0; i < actors.length; i++) {
    const first = actors[i],
      a = frame.positions[first.id];
    for (let j = i + 1; j < actors.length; j++) {
      const second = actors[j],
        b = frame.positions[second.id];
      const meters = Math.hypot(
        ((a.x - b.x) * doc.stageConfig.width) / 100,
        ((a.y - b.y) * doc.stageConfig.depth) / 100,
        (a.z ?? 0) - (b.z ?? 0)
      );
      if (meters < distance)
        warnings.push({
          ids: [first.id, second.id],
          label: first.name + ' · ' + second.name,
          distance: meters,
        });
    }
  }
  return warnings.sort((a, b) => a.distance - b.distance);
}

// 从播放头抓取实际走位。只缩短当前停留，不移动后续拍点。
export function captureFormation(doc: ProjectDocument, time: number, id: string) {
  const startTime = Math.round(time);
  const frames = getSortedFrames(doc.frames);
  if (
    !Number.isFinite(startTime) ||
    startTime < 0 ||
    frames.some((f) => Math.abs(f.startTime - startTime) < 100)
  )
    return;
  const previous = frames.filter((f) => f.startTime < startTime).at(-1);
  const next = frames.find((f) => f.startTime > startTime);
  const end = previous && previous.startTime + previous.duration;
  const splitHold = end != null && end > startTime;
  const scene = evaluateSceneStateAtTime(startTime, frames, doc.performers, doc.transitions ?? []);
  const frame: Frame = {
    id,
    name: '队形 ' + (frames.length + 1),
    startTime,
    duration: Math.max(
      100,
      Math.min(next ? next.startTime - startTime : Infinity, splitHold ? end - startTime : next ? 100 : 2000)
    ),
    positions: structuredClone(scene.positions),
    rotations: { ...scene.rotations },
    hiddenGroupIds: scene.hiddenGroupIds,
  };
  const updated = frames.map((f) =>
    splitHold && f === previous ? { ...f, duration: startTime - f.startTime } : f
  );
  const transitions = doc.transitions?.flatMap((t) => {
    if (t.fromFrameId !== previous?.id || t.toFrameId !== next?.id) return [t];
    return splitHold ? [{ ...t, id: createTransitionId(id, t.toFrameId), fromFrameId: id }] : [];
  });
  return { frame, document: { ...doc, frames: getSortedFrames([...updated, frame]), transitions } };
}
