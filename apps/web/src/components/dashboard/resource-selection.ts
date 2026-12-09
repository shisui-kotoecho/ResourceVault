export type ResourceSelectionMode = "none" | "explicit" | "all_matching";

export interface ResourceSelectionState {
  readonly mode: ResourceSelectionMode;
  readonly selectedIds: ReadonlySet<string>;
  readonly excludedIds: ReadonlySet<string>;
}

export const EMPTY_RESOURCE_SELECTION: ResourceSelectionState = {
  mode: "none",
  selectedIds: new Set<string>(),
  excludedIds: new Set<string>(),
};

export function clearResourceSelection(): ResourceSelectionState {
  return EMPTY_RESOURCE_SELECTION;
}

export function isResourceSelected(state: ResourceSelectionState, resourceId: string): boolean {
  if (state.mode === "all_matching") {
    return !state.excludedIds.has(resourceId);
  }
  if (state.mode === "explicit") {
    return state.selectedIds.has(resourceId);
  }
  return false;
}

export function getSelectedResourceCount(
  state: ResourceSelectionState,
  totalMatchingCount: number,
): number {
  if (state.mode === "all_matching") {
    return Math.max(0, totalMatchingCount - state.excludedIds.size);
  }
  if (state.mode === "explicit") {
    return state.selectedIds.size;
  }
  return 0;
}

export function areAllDisplayedSelected(
  state: ResourceSelectionState,
  displayedIds: readonly string[],
): boolean {
  if (displayedIds.length === 0) return false;
  return displayedIds.every((id) => isResourceSelected(state, id));
}

export function areSomeDisplayedSelected(
  state: ResourceSelectionState,
  displayedIds: readonly string[],
): boolean {
  if (displayedIds.length === 0) return false;
  return displayedIds.some((id) => isResourceSelected(state, id));
}

export function toggleResourceSelection(
  state: ResourceSelectionState,
  resourceId: string,
  totalMatchingCount: number,
): ResourceSelectionState {
  if (state.mode === "all_matching") {
    const nextExcluded = new Set(state.excludedIds);
    if (nextExcluded.has(resourceId)) {
      nextExcluded.delete(resourceId);
    } else {
      nextExcluded.add(resourceId);
    }
    if (nextExcluded.size >= totalMatchingCount) {
      return EMPTY_RESOURCE_SELECTION;
    }
    return {
      mode: "all_matching",
      selectedIds: new Set<string>(),
      excludedIds: nextExcluded,
    };
  }

  const nextSelected = new Set(state.selectedIds);
  if (nextSelected.has(resourceId)) {
    nextSelected.delete(resourceId);
  } else {
    nextSelected.add(resourceId);
  }

  if (nextSelected.size === 0) {
    return EMPTY_RESOURCE_SELECTION;
  }

  return {
    mode: "explicit",
    selectedIds: nextSelected,
    excludedIds: new Set<string>(),
  };
}

/**
 * Default Select All operates strictly on currently displayed/loaded page items.
 * Never silently selects resources from unloaded pages.
 */
export function toggleSelectAllDisplayed(
  state: ResourceSelectionState,
  displayedIds: readonly string[],
): ResourceSelectionState {
  if (displayedIds.length === 0) {
    return EMPTY_RESOURCE_SELECTION;
  }
  if (state.mode === "all_matching" || areAllDisplayedSelected(state, displayedIds)) {
    return EMPTY_RESOURCE_SELECTION;
  }
  return {
    mode: "explicit",
    selectedIds: new Set(displayedIds),
    excludedIds: new Set<string>(),
  };
}

/**
 * Explicit opt-in to select all matching resources across multiple pages for the active filter set.
 */
export function selectAllMatchingResources(totalMatchingCount: number): ResourceSelectionState {
  if (totalMatchingCount <= 0) {
    return EMPTY_RESOURCE_SELECTION;
  }
  return {
    mode: "all_matching",
    selectedIds: new Set<string>(),
    excludedIds: new Set<string>(),
  };
}

export function pruneSelectionIds(
  state: ResourceSelectionState,
  removedIds: readonly string[],
  nextTotalMatchingCount: number,
): ResourceSelectionState {
  if (state.mode === "none" || removedIds.length === 0) {
    return state;
  }
  const removed = new Set(removedIds);
  if (state.mode === "all_matching") {
    const nextExcluded = new Set(Array.from(state.excludedIds).filter((id) => !removed.has(id)));
    if (nextTotalMatchingCount <= nextExcluded.size) {
      return EMPTY_RESOURCE_SELECTION;
    }
    return {
      mode: "all_matching",
      selectedIds: new Set<string>(),
      excludedIds: nextExcluded,
    };
  }

  const nextSelected = new Set(Array.from(state.selectedIds).filter((id) => !removed.has(id)));
  if (nextSelected.size === 0) {
    return EMPTY_RESOURCE_SELECTION;
  }
  return {
    mode: "explicit",
    selectedIds: nextSelected,
    excludedIds: new Set<string>(),
  };
}
