const ORANGE = '#ee5a24'

// bare shapes, so it also works inside a clipPath
const cloud = (fill: string) =>
  `<circle cx="23" cy="35" r="11" fill="${fill}"/><circle cx="37" cy="28" r="14" fill="${fill}"/><circle cx="49" cy="37" r="9" fill="${fill}"/><rect x="8" y="35" width="50" height="16" rx="8" fill="${fill}"/>`

export function logoMark(ink: string, _ground: string, id = 'logo') {
  return `<defs><clipPath id="${id}-c">${cloud('#000')}</clipPath><pattern id="${id}-h" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="2.4" height="5" fill="${ORANGE}"/></pattern></defs><g transform="translate(-1 -0.5)"><g clip-path="url(#${id}-c)"><rect width="34" height="64" fill="${ORANGE}"/><rect x="34" width="30" height="64" fill="url(#${id}-h)"/></g></g><rect x="31.5" y="8" width="3.2" height="48" rx="1.6" fill="${ink}"/>`
}

export const LOGO_TILE = '#18212c'
export const LOGO_TILE_INK = '#f4f6f8'
