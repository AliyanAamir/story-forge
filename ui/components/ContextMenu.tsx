import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';

export type MenuItem = '-' | {label: string; hint?: string; onClick?: () => void; disabled?: boolean; danger?: boolean; checked?: boolean; sub?: MenuItem[]};
export type MenuState = {x: number; y: number; items: MenuItem[]} | null;

export function ContextMenu({menu, onClose}: {menu: MenuState; onClose: () => void}) {
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      if (e.type === 'pointerdown' && (e.target as HTMLElement).closest('.ctx')) return;
      onClose();
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', close);
    window.addEventListener('blur', close);
    window.addEventListener('wheel', close, true);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('wheel', close, true);
    };
  }, [menu, onClose]);
  if (!menu) return null;
  return <Menu x={menu.x} y={menu.y} items={menu.items} onClose={onClose} />;
}

function Menu({x, y, items, onClose}: {x: number; y: number; items: MenuItem[]; onClose: () => void}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({x, y});
  const [open, setOpen] = useState<number | null>(null);
  // keep the menu on screen
  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect();
    setPos({x: Math.min(x, window.innerWidth - r.width - 6), y: Math.min(y, window.innerHeight - r.height - 6)});
  }, [x, y]);
  return (
    <div className="ctx" ref={ref} style={{left: pos.x, top: pos.y}} onContextMenu={(e) => e.preventDefault()} role="menu">
      {items.map((it, i) =>
        it === '-' ? <div key={i} className="ctx-sep" /> : (
          <div
            key={i}
            role="menuitem"
            aria-disabled={it.disabled}
            className={`ctx-item ${it.disabled ? 'disabled' : ''} ${it.danger ? 'danger' : ''} ${open === i ? 'open' : ''}`}
            onPointerEnter={() => setOpen(it.sub ? i : null)}
            onClick={() => {
              if (it.disabled || it.sub) return;
              onClose();
              it.onClick?.();
            }}
          >
            <span className="ctx-check">{it.checked ? '✓' : ''}</span>
            <span className="ctx-label">{it.label}</span>
            {it.hint && <span className="ctx-hint">{it.hint}</span>}
            {it.sub && <span className="ctx-hint">▸</span>}
            {it.sub && open === i && <SubMenu items={it.sub} onClose={onClose} />}
          </div>
        ),
      )}
    </div>
  );
}

function SubMenu({items, onClose}: {items: MenuItem[]; onClose: () => void}) {
  const ref = useRef<HTMLDivElement>(null);
  const [flip, setFlip] = useState(false);
  useLayoutEffect(() => setFlip(ref.current!.getBoundingClientRect().right > window.innerWidth - 6), []);
  return (
    <div className={`ctx ctx-sub ${flip ? 'flip' : ''}`} ref={ref}>
      {items.map((it, i) =>
        it === '-' ? <div key={i} className="ctx-sep" /> : (
          <div key={i} role="menuitem" className={`ctx-item ${it.disabled ? 'disabled' : ''}`} onClick={(e) => (e.stopPropagation(), !it.disabled && (onClose(), it.onClick?.()))}>
            <span className="ctx-check">{it.checked ? '✓' : ''}</span>
            <span className="ctx-label">{it.label}</span>
            {it.hint && <span className="ctx-hint">{it.hint}</span>}
          </div>
        ),
      )}
    </div>
  );
}
