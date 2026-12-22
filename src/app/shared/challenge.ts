/** A picture of the one-time code of the owner (F2): `bits` has w*h characters "0" or "1", row by row. Not text, not an image file. */
export interface ChallengeBitmap {
  w: number;
  h: number;
  bits: string;
}

export const CODE_LENGTH = 5;
