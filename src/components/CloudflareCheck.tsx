import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * A site's Cloudflare check, inside Lumina. When Lumina needs a site's check, this panel opens and the check
 * page itself is laid exactly over the panel's frame, so you tick the real box (Cloudflare doesn't accept clicks
 * passed on by software). The panel closes by itself once you're through.
 */
export function CloudflareCheck() {
  const [host, setHost] = useState('');
  const slot = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const cf = window.lumina.cf;
    if (!cf) return;
    return cf.on((ev) => {
      if (ev.type === 'show') {
        setHost(ev.host ?? '');
      } else if (ev.type === 'close') {
        setHost('');
      }
    });
  }, []);

  // Tell Lumina where the frame is, now and whenever the layout or the window changes.
  useLayoutEffect(() => {
    const cf = window.lumina.cf;
    const el = slot.current;
    if (!cf || !host || !el) return;
    const send = () => {
      const r = el.getBoundingClientRect();
      cf.area({ x: r.left, y: r.top, width: r.width, height: r.height });
    };
    send();
    const ro = new ResizeObserver(send);
    ro.observe(el);
    window.addEventListener('resize', send);
    const off = cf.onPlace(send);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', send);
      off();
    };
  }, [host]);

  if (!host) return null;
  return (
    <div className="cf-check" role="dialog" aria-label={`${host}: confirm you're human`}>
      <div className="cf-check-card">
        <div className="cf-check-head">
          <div>
            <b>{host}</b> wants to check you're human
            <small>Tick the box below. This closes by itself once you're through.</small>
          </div>
          <button className="btn ghost" onClick={() => window.lumina.cf?.cancel()}>
            Cancel
          </button>
        </div>
        {/* The check page itself opens right over this frame. */}
        <div ref={slot} className="cf-check-slot" onClick={() => window.dispatchEvent(new Event('resize'))}>
          <div className="cf-check-wait">Opening the check…</div>
        </div>
      </div>
    </div>
  );
}
