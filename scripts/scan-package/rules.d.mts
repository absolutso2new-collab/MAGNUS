export interface Finding {
  file: string;
  rule: string;
  line: number;
}
export declare function scanText(rel: string, text: string, ctx: { terms: string[]; strict: boolean }): Finding[];
export declare function findDataFiles(entries: string[]): Finding[];
export declare const isOurs: (rel: string) => boolean;
export declare const isTextFile: (rel: string) => boolean;
export declare function cleanTerms(candidates: (string | undefined)[]): string[];
