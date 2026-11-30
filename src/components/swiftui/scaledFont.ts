import { font } from '@expo/ui/swift-ui/modifiers';

type Weight = Parameters<typeof font>[0]['weight'];
type TextStyle = NonNullable<Parameters<typeof font>[0]['textStyle']>;

/** iOS text styles by their default size; 14 takes subheadline's 15, the usual pairing. */
const STYLE_FOR_SIZE: Partial<Record<number, TextStyle>> = {
  22: 'title2',
  20: 'title3',
  17: 'body',
  16: 'callout',
  15: 'subheadline',
  14: 'subheadline',
  13: 'footnote',
  12: 'caption',
  11: 'caption2',
};

/**
 * font({ size, weight }) that grows with the user's Dynamic Type setting, as the
 * text style of that default size (@expo/ui only scales by text style). Display
 * sizes with no text style, and grids sized to their text, keep a fixed font.
 */
export function scaledFont(size: number, weight?: Weight) {
  const textStyle = STYLE_FOR_SIZE[size];
  return textStyle ? font({ textStyle, weight }) : font({ size, weight });
}
