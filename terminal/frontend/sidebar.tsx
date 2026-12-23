import { useRef } from 'react';
import { report, request, type PaneLayout } from '../protocol/client';

// The frame cannot access host storage. Resize locally and commit once per drag.
export function SidebarDivider({ layout }: { layout: PaneLayout }) {
  const drag = useRef<{ start: number; width: number }>();
  const { sidebarWidth, sidebarMin, sidebarMax } = layout;
  const limit = (value: number) => Math.max(sidebarMin, Math.min(Math.round(value), sidebarMax));
  const save = (width: number | null) => request({ action: 'layout', operation: 'resize', width }).catch(report);
  return (
    <div
      className="sidebar-divider"
      role="separator"
      tabIndex={0}
      aria-label="调整服务器侧栏宽度"
      title="调整服务器侧栏宽度 · 双击恢复默认宽度"
      aria-orientation="vertical"
      aria-valuenow={sidebarWidth}
      aria-valuemin={sidebarMin}
      aria-valuemax={sidebarMax}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { start: event.clientX, width: sidebarWidth };
      }}
      onPointerMove={(event) => {
        if (!drag.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const next = limit(drag.current.width + event.clientX - drag.current.start);
        const panel = event.currentTarget.previousElementSibling as HTMLElement;
        panel.style.width = next + 'px';
      }}
      onLostPointerCapture={(event) => {
        if (!drag.current) return;
        drag.current = undefined;
        const panel = event.currentTarget.previousElementSibling;
        if (panel) void save(limit(panel.getBoundingClientRect().width));
      }}
      onDoubleClick={() => save(null)}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        void save(limit(sidebarWidth + (event.key === 'ArrowLeft' ? -12 : 12)));
      }}
    />
  );
}
