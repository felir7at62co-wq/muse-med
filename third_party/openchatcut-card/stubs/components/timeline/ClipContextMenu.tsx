// Stand-in for upstream src/components/timeline/ClipContextMenu: the edit card offers only the edits its cut state and export understand
// (split, delete, ripple delete). Muse code, covered by the licence of this directory.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { theme, themeAlpha } from '../../../src/theme';
import type { EditorCommands } from '../../../src/editor/store';
import { removeItemsFromState } from '../../../src/editor/multiSelect';
import type { TimelineItem, TimelineState } from '../../../src/editor/types';
import { Icon, type IconName } from '../../../src/components/icons';
import { useT } from '../../../src/i18n/locale';

interface Props {
  item: TimelineItem;
  x: number;
  y: number;
  playhead: number;
  commands: EditorCommands;
  timeline: TimelineState;
  selectedIds: string[];
  onClose: () => void;
}

export function ClipContextMenu({ item, x, y, playhead, commands, timeline, selectedIds, onClose }: Props & Record<string, unknown>) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const batchIds = selectedIds.includes(item.id) && selectedIds.length > 1 ? selectedIds : [item.id];
  const batchN = batchIds.length;
  const inside = playhead > item.startFrame && playhead < item.startFrame + item.durationInFrames;
  const run = (fn: () => void) => () => { fn(); onClose(); };

  useEffect(() => {
    const onDown = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('pointerdown', onDown, true); window.removeEventListener('keydown', onKey); };
  }, [onClose]);

  const [pos, setPos] = useState(() => ({ left: Math.min(x, window.innerWidth - 210), top: Math.min(y, window.innerHeight - 140) }));
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    setPos({ left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) });
  }, [x, y]);

  return (
    <div ref={ref} className="ec-ctx" style={{
      position: 'fixed', left: pos.left, top: pos.top, zIndex: 100, minWidth: 200,
      background: theme.panelAlt, border: `0.5px solid ${theme.borderLight}`, borderRadius: 5,
      boxShadow: `0 12px 36px ${themeAlpha.shadow(0.55)}`, padding: 5, fontSize: 12.5, color: theme.text,
    }}>
      <Item label={t('切分')} icon="scissors" shortcut="C" disabled={!inside || batchN > 1}
        onClick={run(() => commands.splitItem(item.id, playhead))} />
      <div style={{ height: 0.5, background: theme.border, margin: '5px 6px' }} />
      <Item label={batchN > 1 ? t('删除（{n}）', { n: batchN }) : t('删除')} icon="trash" danger shortcut="⌫"
        onClick={run(() => {
          if (batchN === 1) commands.removeItem(batchIds[0]!);
          else commands.applyState(removeItemsFromState(timeline, batchIds, false));
        })} />
      <Item label={batchN > 1 ? t('波纹删除（{n}）', { n: batchN }) : t('波纹删除（合缝）')} icon="trash" danger shortcut="⇧⌫"
        onClick={run(() => {
          if (batchN === 1) commands.rippleDeleteItem(batchIds[0]!);
          else commands.applyState(removeItemsFromState(timeline, batchIds, true));
        })} />
    </div>
  );
}

function Item({ label, icon, shortcut, disabled, danger, onClick }: {
  label: string; icon: IconName; shortcut?: string; disabled?: boolean; danger?: boolean; onClick?: () => void;
}) {
  return (
    <button disabled={disabled} onClick={onClick}
      style={{
        display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'left', background: 'none', border: 'none',
        borderRadius: 6, padding: '7px 9px', fontSize: 12.5, cursor: disabled ? 'default' : 'pointer',
        color: disabled ? theme.textDim : danger ? theme.accent : theme.text, opacity: disabled ? 0.45 : 1,
      }}
      onMouseEnter={(e) => { if (!disabled) e.currentTarget.style.background = theme.bg; }}
      onMouseLeave={(e) => { e.currentTarget.style.background = 'none'; }}>
      <span style={{ width: 16, display: 'grid', placeItems: 'center', lineHeight: 0, color: danger ? theme.accent : theme.textDim }}><Icon name={icon} size={15} /></span>
      <span style={{ flex: 1 }}>{label}</span>
      {shortcut && <span style={{ color: theme.textDim, fontSize: 10.5, fontVariantNumeric: 'tabular-nums' }}>{shortcut}</span>}
    </button>
  );
}
