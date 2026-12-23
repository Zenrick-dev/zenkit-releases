export declare const guidance: string;
export declare function hierarchyGuard(
  event: string,
  payload: unknown,
  dir?: string,
): boolean;
export declare function requiresHierarchy(text: string): boolean;
export declare function unsafeLaunch(command: string): boolean;
