import { useCallback, useState } from 'react';

/** useState that remembers its value on this device (survives closing the app). */
export function usePersisted<T extends string | number | boolean>(key: string, initial: T, valid?: (v: T) => boolean) {
  const full = 'lumina.ui.' + key;
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(full);
      if (raw == null) return initial;
      const v = JSON.parse(raw) as T;
      return typeof v === typeof initial && (!valid || valid(v)) ? v : initial;
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (v: T | ((prev: T) => T)) =>
      setValue((prev) => {
        const next = typeof v === 'function' ? (v as (p: T) => T)(prev) : v;
        try {
          localStorage.setItem(full, JSON.stringify(next));
        } catch {
          /* storage full */
        }
        return next;
      }),
    [full],
  );
  return [value, set] as const;
}
