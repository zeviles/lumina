/// <reference types="vite/client" />
/** Text files taken in as they are (the extension runtime, built by npm run build:runtime). */
declare module '*.txt' {
  const text: string;
  export default text;
}
declare module '*.txt?raw' {
  const text: string;
  export default text;
}
