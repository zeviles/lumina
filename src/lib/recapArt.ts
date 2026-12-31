// The emblem of a recap, made of your own numbers: 24 petals for the hours of the day, a ring for the months (or days).
import type { Recap } from './recap';

const at = (r: number, deg: number) => {
  const a = ((deg - 90) * Math.PI) / 180;
  return `${(r * Math.cos(a)).toFixed(2)} ${(r * Math.sin(a)).toFixed(2)}`;
};
const wedge = (r0: number, r1: number, a0: number, a1: number) => `M${at(r0, a0)}L${at(r1, a0)}A${r1.toFixed(2)} ${r1.toFixed(2)} 0 0 1 ${at(r1, a1)}L${at(r0, a1)}A${r0} ${r0} 0 0 0 ${at(r0, a0)}Z`;

/** Around 0,0 with a radius of 100. */
export function emblem(r: Pick<Recap, 'hours' | 'parts'>): { petals: string[]; ring: { d: string; on: number }[] } {
  const top = Math.max(...r.hours, 1);
  const most = Math.max(...r.parts.map((p) => p.value), 1);
  const step = 360 / r.parts.length;
  return {
    petals: r.hours.map((v, h) => wedge(46, 50 + 50 * Math.sqrt(v / top), h * 15 + 2, h * 15 + 13)),
    ring: r.parts.map((p, i) => ({ d: wedge(31, 40, i * step + step * 0.1, (i + 1) * step - step * 0.1), on: p.value ? 0.3 + 0.7 * Math.sqrt(p.value / most) : 0.1 })),
  };
}
