export function visibleSelectionState(
  pages: readonly { id: number }[],
  selected: ReadonlySet<number>,
): { allSelected: boolean; indeterminate: boolean } {
  let visibleSelected = 0
  for (const page of pages) {
    if (selected.has(page.id)) visibleSelected += 1
  }
  return {
    allSelected: pages.length > 0 && visibleSelected === pages.length,
    indeterminate: visibleSelected > 0 && visibleSelected < pages.length,
  }
}
