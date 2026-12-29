import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * A horizontal row of cards with an arrow tab on each side (shown while there's more that way). The mouse
 * wheel only ever scrolls the page up and down; rows move with the arrows, a mouse drag, or a touch / trackpad
 * swipe.
 */
export function Row({ title, subtitle, action, fold, children }: { title: string; subtitle?: string; action?: ReactNode; /** Can be folded to its name. */ fold?: { on: boolean; toggle: () => void }; children: ReactNode }) {
  return (
    <section className={fold?.on ? 'row folded' : 'row'}>
      <div className="row-head">
        <div className="row-titles">
          {fold ? (
            <h2>
              <button className="row-fold" onClick={fold.toggle} aria-expanded={!fold.on} title={fold.on ? 'Open this row' : 'Fold this row'}>
                {title}
                <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden>
                  <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            </h2>
          ) : (
            <h2>{title}</h2>
          )}
          {subtitle && !fold?.on && <div className="row-sub">{subtitle}</div>}
        </div>
        {action && <div className="row-actions">{action}</div>}
      </div>
      {!fold?.on && <RowScroller>{children}</RowScroller>}
    </section>
  );
}

/** The scrolling strip itself, with its two arrows. */
export function RowScroller({ children }: { children: ReactNode }) {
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
      el.scrollLeft = down.left - dx;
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
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    const ro = new ResizeObserver(update);
    ro.observe(el);
    const mo = new MutationObserver(update);
    mo.observe(el, { childList: true });
    return () => {
      el.removeEventListener('scroll', update);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      ro.disconnect();
      mo.disconnect();
    };
  }, []);

  /** Moves one screenful of whole cards. */
  const page = (dir: 1 | -1) => {
    const el = ref.current;
    if (!el) return;
    const card = el.firstElementChild as HTMLElement | null;
    const gap = parseFloat(getComputedStyle(el).columnGap) || 16;
    const step = card ? card.offsetWidth + gap : 180;
    const n = Math.max(1, Math.floor((el.clientWidth - 40) / step));
    el.scrollBy({ left: dir * n * step, behavior: 'smooth' });
  };

  return (
    <div className={`row-scroll-wrap${edges.left ? ' more-left' : ''}${edges.right ? ' more-right' : ''}`}>
      <button className="row-arrow left" aria-label="Scroll left" tabIndex={edges.left ? 0 : -1} onClick={() => page(-1)}>
        <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden>
          <path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <div className="row-scroll" ref={ref}>
        {children}
      </div>
      <button className="row-arrow right" aria-label="Scroll right" tabIndex={edges.right ? 0 : -1} onClick={() => page(1)}>
        <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden>
          <path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </div>
  );
}
