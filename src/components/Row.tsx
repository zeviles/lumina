import { useRef, type ReactNode } from 'react';
import { IChevronL, IChevronR } from './icons';

export function Row({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const scroll = (dir: number) => ref.current?.scrollBy({ left: dir * ref.current.clientWidth * 0.8, behavior: 'smooth' });
  return (
    <section className="row">
      <div className="row-head">
        <h2>{title}</h2>
        <div className="row-actions">
          {action}
          <button className="icon-btn glass" onClick={() => scroll(-1)} aria-label="Scroll left">
            <IChevronL size={18} />
          </button>
          <button className="icon-btn glass" onClick={() => scroll(1)} aria-label="Scroll right">
            <IChevronR size={18} />
          </button>
        </div>
      </div>
      <div className="row-scroll" ref={ref}>
        {children}
      </div>
    </section>
  );
}
