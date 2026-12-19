// Built on its own (npm run build:runtime) into bundle.txt and loaded, as text, inside the extension sandbox of each
// platform. It makes scripts written for other apps answer like Lumina's own extensions.
import { ADAPTERS } from './adapters';

export function adapt(format: string, info: Record<string, any>, code: string, fetch: any): Record<string, any> {
  const make = ADAPTERS[format];
  if (!make) throw new Error(`This Lumina doesn't know the ${format} format yet. Update Lumina.`);
  return make({ code, info, fetch });
}
