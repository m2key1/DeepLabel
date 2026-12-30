export const IMAGE_SIZES = [
  { label: 'Standard', edge: 1600 },
  { label: 'Large', edge: 3000 },
  { label: 'Very large', edge: 4000 },
]

/** What a size is called, or nothing for one a person typed. */
export function imageSizeName(edge: number): string | undefined {
  return IMAGE_SIZES.find((size) => size.edge === edge)?.label
}
