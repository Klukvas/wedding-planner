/** The model has no door: an entrance is a caption the couple puts on the plan. */
const ENTRANCE = /(^|\s)(вхід|вхiд|вход|wejście|wejscie|entrance|entry)(\s|$)/iu;

export const isEntranceCaption = (text: string | null): boolean =>
  ENTRANCE.test(text?.trim() ?? '');
