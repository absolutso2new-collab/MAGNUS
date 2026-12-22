export declare const FUSE_OFF: 48;
export declare const FUSE_ON: 49;
export interface ExpectedFuse {
  key: string;
  name: string;
  index: number;
  enabled: boolean;
  ownerDecision?: boolean;
}
export declare const EXPECTED_FUSES: ExpectedFuse[];
export declare function findFuseProblems(wire: Record<string, number>): string[];
export declare function findConfigFuseProblems(config: Record<string, unknown> | undefined): string[];
