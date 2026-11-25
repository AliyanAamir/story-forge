import {useState} from 'react';
import {ContextMenu, MenuItem} from './ContextMenu';

export type TopMenu = {label: string; items: MenuItem[]; badge?: string};

// App menus in the title bar (File, Edit, View…): click to open, then hover to move between them like a native menu bar.
export function MenuBar({menus}: {menus: TopMenu[]}) {
  const [open, setOpen] = useState<{i: number; x: number; y: number} | null>(null);
  const show = (i: number, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setOpen({i, x: r.left, y: r.bottom + 4});
  };
  return (
    <nav className="menubar" role="menubar">
      {menus.map((m, i) => (
        <button
          key={m.label}
          className={`mb-item ${open?.i === i ? 'on' : ''}`}
          onPointerDown={(e) => (e.stopPropagation(), open?.i === i ? setOpen(null) : show(i, e.currentTarget))}
          onPointerEnter={(e) => open && open.i !== i && show(i, e.currentTarget)}
        >
          {m.label}{m.badge && <span className="mb-badge">{m.badge}</span>}
        </button>
      ))}
      <ContextMenu key={open?.i ?? -1} menu={open && {x: open.x, y: open.y, items: menus[open.i].items}} onClose={() => setOpen(null)} />
    </nav>
  );
}
