// Types for the Emscripten module built from core/ (see core/CMakeLists.txt, target hisaab_wasm).
export interface HisaabModule {
  cwrap(name: string, ret: 'string', args: Array<'string' | 'number'>): (...args: Array<string | number>) => string
}
declare const createHisaab: (options?: { locateFile?: (path: string) => string }) => Promise<HisaabModule>
export default createHisaab
