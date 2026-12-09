import { describe, expect, it } from "vitest";
import {
  areAllDisplayedSelected,
  clearResourceSelection,
  EMPTY_RESOURCE_SELECTION,
  getSelectedResourceCount,
  isResourceSelected,
  pruneSelectionIds,
  selectAllMatchingResources,
  toggleResourceSelection,
  toggleSelectAllDisplayed,
} from "./resource-selection";

describe("resource-selection state helpers", () => {
  const page1 = ["r1", "r2", "r3"];

  it("supports selecting and deselecting individual and multiple resources", () => {
    let state = EMPTY_RESOURCE_SELECTION;
    expect(getSelectedResourceCount(state, 10)).toBe(0);

    state = toggleResourceSelection(state, "r1", 10);
    expect(state.mode).toBe("explicit");
    expect(isResourceSelected(state, "r1")).toBe(true);
    expect(isResourceSelected(state, "r2")).toBe(false);
    expect(getSelectedResourceCount(state, 10)).toBe(1);

    state = toggleResourceSelection(state, "r2", 10);
    expect(getSelectedResourceCount(state, 10)).toBe(2);

    state = toggleResourceSelection(state, "r1", 10);
    expect(isResourceSelected(state, "r1")).toBe(false);
    expect(getSelectedResourceCount(state, 10)).toBe(1);

    state = toggleResourceSelection(state, "r2", 10);
    expect(state.mode).toBe("none");
    expect(getSelectedResourceCount(state, 10)).toBe(0);
  });

  it("selects only the current page by default and deselects all on second toggle", () => {
    let state = toggleSelectAllDisplayed(EMPTY_RESOURCE_SELECTION, page1);
    expect(state.mode).toBe("explicit");
    expect(getSelectedResourceCount(state, 50)).toBe(3); // Never silently selects other pages!
    expect(areAllDisplayedSelected(state, page1)).toBe(true);
    expect(isResourceSelected(state, "r99")).toBe(false);

    // Second toggle clears selection
    state = toggleSelectAllDisplayed(state, page1);
    expect(state.mode).toBe("none");
    expect(getSelectedResourceCount(state, 50)).toBe(0);
  });

  it("supports explicit select-all-matching across pages and individual exclusions", () => {
    let state = selectAllMatchingResources(50);
    expect(state.mode).toBe("all_matching");
    expect(getSelectedResourceCount(state, 50)).toBe(50);
    expect(isResourceSelected(state, "r1")).toBe(true);
    expect(isResourceSelected(state, "r49")).toBe(true);

    // Unchecking one item records an exclusion without losing the rest
    state = toggleResourceSelection(state, "r2", 50);
    expect(state.mode).toBe("all_matching");
    expect(isResourceSelected(state, "r2")).toBe(false);
    expect(getSelectedResourceCount(state, 50)).toBe(49);

    // Re-checking removes exclusion
    state = toggleResourceSelection(state, "r2", 50);
    expect(isResourceSelected(state, "r2")).toBe(true);
    expect(getSelectedResourceCount(state, 50)).toBe(50);

    // Clear resets completely
    state = clearResourceSelection();
    expect(state.mode).toBe("none");
    expect(getSelectedResourceCount(state, 50)).toBe(0);
  });

  it("prunes removed IDs cleanly", () => {
    let state = toggleSelectAllDisplayed(EMPTY_RESOURCE_SELECTION, page1);
    state = pruneSelectionIds(state, ["r1", "r3"], 1);
    expect(getSelectedResourceCount(state, 1)).toBe(1);
    expect(isResourceSelected(state, "r2")).toBe(true);
  });
});
