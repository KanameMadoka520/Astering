// Quoted names and whitespace boundaries must match between search and quick creation.
export const prefixed = /(^|\s)([!#@*+])(?:"([^"]+)"|'([^']+)'|([^'"\s][^\s]*))(?=\s|$)/g
