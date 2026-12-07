/** true u `npm run dev`, false u izradi za GitHub Pages (esbuild define). */
declare const __DEV__: boolean;

/** Razvojni poslužitelj ga poveća kad se promijeni project/ ili public/ (v. scripts/build.mjs). */
declare module 'virtual:static-version' {
  const version: number;
  export default version;
}
