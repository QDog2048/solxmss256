/**
 * d5 logo: a Q drawn in a single stroke, the door circle then the tangent tail,
 * like the Q of the site font; a keyhole in the center.
 * Monochrome: the `acid` parameter is kept for call compatibility, it is no longer used.
 */
export const MARK_INNER = (ink = "currentColor") =>
  `<path d="M11.8 19.8A7.8 7.8 0 1 1 11.801 19.8L20 19.8" stroke="${ink}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>` +
  `<circle cx="11.8" cy="11" r="1.9" fill="${ink}"/><path d="M10.75 12L10.2 15.4H13.4L12.85 12Z" fill="${ink}"/>`;

export const MARK = (_acid = "var(--acid)", ink = "currentColor") =>
  `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">${MARK_INNER(ink)}</svg>`;

export const FAVICON =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="3" fill="#060709"/>` +
  `<g transform="translate(4 4)" fill="none">${MARK_INNER("#f2f4f7")}</g></svg>`;
