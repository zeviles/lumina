import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * A horizontal row of cards. No arrow buttons: the mouse wheel over the row scrolls it sideways (and lets the
 * page scroll on once the row reaches its end), the row can be dragged with the mouse, and touch / trackpad
 * swipes work as usual. Soft edges show when there's more to either side.
 */
export function Row({ title, subtitle, action, children }: { title: string; subtitle?: string; action?: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const max = el.scrollWidth - el.clientWidth;
      setEdges((e) => {
        const next = { left: el.scrollLeft > 4, right: el.scrollLeft < max - 4 };
        return e.left === next.left && e.right === next.right ? e : next;
      });
    };
    // Wheel: vertical wheel turns into sideways scrolling while the row can still move that way.
    let target = el.scrollLeft;
    let raf = 0;
    const glide = () => {
      const d = target - el.scrollLeft;
      if (Math.abs(d) < 1) {
        el.scrollLeft = target;
        raf = 0;
        return;
      }
      el.scrollLeft += d * 0.25;
      raf = requestAnimationFrame(glide);
    };
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return; // trackpad sideways swipe / zoom: native
      const max = el.scrollWidth - el.clientWidth;
      if (max <= 0) return;
      const step = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaMode === 2 ? e.deltaY * el.clientWidth : e.deltaY;
      const from = raf ? target : el.scrollLeft;
      if ((step < 0 && from <= 0) || (step > 0 && from >= max - 1)) return; // at the end: let the page scroll
      e.preventDefault();
      target = Math.max(0, Math.min(max, from + step * 1.2));
      if (!raf) raf = requestAnimationFrame(glide);
    };
    // Drag with the mouse (touch already scrolls natively). A real drag swallows the click that follows.
    let down: { x: number; left: number; moved: boolean } | null = null;
    const onDown = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      down = { x: e.clientX, left: el.scrollLeft, moved: false };
    };
    const onMove = (e: PointerEvent) => {
      if (!down) return;
      const dx = e.clientX - down.x;
      if (!down.moved && Math.abs(dx) < 6) return;
      if (!down.moved) {
        down.moved = true;
        el.classList.add('dragging');
        try {
          el.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
      }
      if (raf) (cancelAnimationFrame(raf), (raf = 0));
      el.scrollLeft = down.left - dx;
      target = el.scrollLeft;
    };
    const onUp = () => {
      if (down?.moved) {
        const swallow = (ev: Event) => (ev.stopPropagation(), ev.preventDefault());
        el.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => el.removeEventListener('click', swallow, { capture: true }), 50);
      }
      down = null;
      el.classList.remove('dragging');
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      el.removeEventListener('scroll', update);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      ro.disconnect();
    };
  }, []);

  return (
    <section className="row">
      <div className="row-head">
        <div className="row-titles">
          <h2>{title}</h2>
          {subtitle && <div className="row-sub">{subtitle}</div>}
        </div>
        {action && <div className="row-actions">{action}</div>}
      </div>
      <div className={`row-scroll-wrap${edges.left ? ' more-left' : ''}${edges.right ? ' more-right' : ''}`}>
        <div className="row-scroll" ref={ref}>
          {children}
        </div>
      </div>
    </section>
  );
}
