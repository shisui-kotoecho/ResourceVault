# ResourceVault — UI Design Specification (`DESIGN_SPEC.md`)

**Authoritative Visual Reference:** [`docs/design/reference-dashboard.png`](./reference-dashboard.png) (Square UI Dark Bookmark Dashboard, `1024×642` native capture -> `1440×900` CSS desktop baseline, scale `1.406x`)  
**Policy:** Desktop reproduces the reference layout, dark inset shell, proportions, colors, typography, borders, iconography, and card split as closely as possible. Tablet and mobile adapt responsively while preserving the exact same visual language and tokens.

---

## 1. Spatial Architecture & Inset Shell

The interface uses an **inset dark workspace shell**:

- **Outer Shell & Left Sidebar (`#171717`)**: Matte dark charcoal fills the entire viewport background and forms the collapsible left navigation rail (`256px` wide on desktop) plus an `8px` outer margin framing the main panel on top, right, and bottom.
- **Main Content Panel (`#0A0A0A`)**: Recessed near-black rounded container (`rounded-xl` / `12px`, `1px solid #222222`) holding the fixed top toolbar and scrollable dashboard workspace.
- **Grid Rail Alignment**: The 4-column statistics cards row and the 4-column resource cards grid share identical outer horizontal padding (`20px–24px`) and gap (`14px–16px`) so left and right vertical edges align cleanly down the page.

---

## 2. Exact Color & Surface Tokens (Sampled from Reference)

### Surfaces & Borders

| Token                   | Value                    | Element                                                          |
| ----------------------- | ------------------------ | ---------------------------------------------------------------- |
| `--bg-shell`            | `#171717`                | Viewport outer frame & left sidebar background                   |
| `--bg-canvas`           | `#0A0A0A`                | Main inset panel canvas                                          |
| `--bg-surface`          | `#141414`                | Stat cards, resource card body (lower zone), list rows           |
| `--bg-surface-elevated` | `#171717`                | Popovers, dropdown menus, dialogs, drawers                       |
| `--bg-card-preview`     | `#212121`                | Resource card upper preview band                                 |
| `--bg-preview-tile`     | `#0B0B0B`                | Centered `46×46` emblem tile inside card preview                 |
| `--bg-input-sidebar`    | `#1F1F1F`                | Sidebar search input                                             |
| `--bg-input-toolbar`    | `#121212`                | Toolbar search, view toggle track, sort & filter buttons         |
| `--bg-nav-active`       | `#262626`                | Active sidebar row (`All Resources`), active view-toggle segment |
| `--bg-nav-hover`        | `#202020`                | Sidebar & secondary control hover                                |
| `--bg-footer-pill`      | `#0E0E0E`                | Sidebar bottom footer pill                                       |
| `--bg-card-action`      | `rgba(14, 14, 14, 0.85)` | Floating Heart & `...` icon buttons on card preview              |
| `--border-hairline`     | `#1D1D1D`                | Top toolbar bottom divider                                       |
| `--border-subtle`       | `#232323`                | Inset panel, stat cards, resource cards                          |
| `--border-control`      | `#2A2A2A`                | Inputs, buttons, active popovers (`#363636` card hover)          |

### Typography & Semantic Accents

| Token                   | Value                 | Usage                                                               |
| ----------------------- | --------------------- | ------------------------------------------------------------------- |
| `--text-primary`        | `#FAFAFA`             | Headings, stat values, card titles, active nav labels               |
| `--text-secondary`      | `#D4D4D4`             | Inactive nav items, toolbar labels                                  |
| `--text-muted`          | `#8C8C8C`             | Card descriptions, stat labels                                      |
| `--text-subtle`         | `#737373`             | Section headers (`COLLECTIONS`, `TAGS`), placeholders, `⌘K`, counts |
| `--cta-bg` / `--cta-fg` | `#FAFAFA` / `#0A0A0A` | Solid off-white `+ Add Resource` primary CTA (hover `#E5E5E5`)      |
| `--favorite-active`     | `#F42C37`             | Filled crimson favorite heart icon                                  |
| `--favorite-inactive`   | `#E5E5E5`             | Hollow outline heart icon                                           |
| `--stat-blue`           | `#142336` / `#3B82F6` | Stat Card 1 (`Total Resources`, `Bookmark` icon)                    |
| `--stat-amber`          | `#2C1E10` / `#F59E0B` | Stat Card 2 (`Favorites`, `Star` icon)                              |
| `--stat-purple`         | `#231736` / `#A855F7` | Stat Card 3 (`Collections`, `Folder` icon)                          |
| `--stat-emerald`        | `#12261F` / `#10B981` | Stat Card 4 (`Tags Used`, `Tag` icon)                               |

### 7-Tone Translucent Tag Palette

| Tone        | Background | Foreground | Border                      | Reference Examples |
| ----------- | ---------- | ---------- | --------------------------- | ------------------ |
| **Blue**    | `#132238`  | `#60A5FA`  | `rgba(59, 130, 246, 0.28)`  | React, TypeScript  |
| **Purple**  | `#241634`  | `#C084FC`  | `rgba(168, 85, 247, 0.28)`  | UI/UX              |
| **Cyan**    | `#11272D`  | `#22D3EE`  | `rgba(34, 211, 238, 0.26)`  | Tailwind           |
| **Emerald** | `#112820`  | `#34D399`  | `rgba(52, 211, 153, 0.26)`  | Tutorial, Free     |
| **Amber**   | `#2D2111`  | `#FBBF24`  | `rgba(245, 158, 11, 0.28)`  | Documentation      |
| **Rose**    | `#32161E`  | `#FB7185`  | `rgba(251, 113, 133, 0.26)` | Video, PDF         |
| **Neutral** | `#262626`  | `#E5E5E5`  | `#383838`                   | Next.js, General   |

---

## 3. Typography & Spacing

- **Font**: Self-hosted `@fontsource/inter` (400, 500, 600, 700) — zero external CDN dependency.
- **Scale**:
  - Stat metric number: `22px`, `font-bold`, `leading-none`, `tabular-nums`
  - Section title (`All Resources`): `16px`, `font-semibold`, `tracking-[-0.015em]`
  - Toolbar view title: `15px`, `font-semibold`
  - Card title: `14.5px`, `font-semibold`, `line-clamp-1`
  - Sidebar header brand & nav items: `13px–13.5px`, `font-medium`
  - Card description / subtitle / stat label: `12.5px`, `font-normal`, `leading-[1.45]`
  - Toolbar button labels: `12.5px`, `font-medium`
  - Sidebar tag pills: `11.5px`, `font-medium` (with `11px` leading `Tag` icon)
  - Card tag pills: `10.5px–11px`, `font-medium` (text-only, no leading icon)
  - Collapsible section labels (`COLLECTIONS`, `TAGS`): `10.5px`, `font-semibold`, `uppercase`, `tracking-[0.06em]`

---

## 4. Component Specifications

### 4.1 Left Sidebar (`256px` Desktop / Drawer on `< 1024px`)

1. **Header (`h-10`)**: Left gradient orb (`26×26`) + workspace name (`ResourceVault`) + `ChevronDown` (opens Workspace Switcher dropdown); Right `28×28` circular user avatar (opens Account menu).
2. **Sidebar Search (`h-[34px]`)**: `bg-[#1F1F1F] border border-[#2B2B2B] rounded-lg`, left `Search` icon (`14px`), placeholder `"Search Resources..."`, right `⌘K` shortcut hint.
3. **`COLLECTIONS` Collapsible Group**: Header with `ChevronDown` + `COLLECTIONS` + subtle `+` button to add a collection. First item `All Resources` (`Bookmark` icon, count, active `bg-[#262626]` + trailing `ChevronRight`). Subsequent rows show Lucide collection icons (`Palette`, `Code2`, `Wrench`, `BookOpen`, `Sparkles`, `Folder`), label, and right-aligned tabular count.
4. **`TAGS` Collapsible Group**: Header with `ChevronDown` + `TAGS`. Wrapped flex cloud (`gap-1.5`) of tinted tag pills with `11px` `Tag` icon; clicking toggles tag filtering (selected pills show crisp `ring-1 ring-current`).
5. **Lifecycle Navigation**: `Favorites` (`Star`), `Archive` (`Archive`), `Trash` (`Trash2`) — clean vertical spacing without harsh divider rules; active state uses `bg-[#262626] text-[#FAFAFA]`.
6. **Footer Pill (`mt-auto`)**: Full-width `h-9 bg-[#0E0E0E] border border-[#242424] rounded-lg` centered `Globe` icon + instance host (`resourcevault.local`), opening quick workspace/instance info.

### 4.2 Top Toolbar (`h-[52px]`, `px-5`, `border-b border-[#1D1D1D]`)

- **Left**: `PanelLeft` sidebar toggle button + active view title (`Resources`, collection name, `Favorites`, `Archive`, or `Trash`).
- **Right (`gap-2`)**:
  - Global Search input (`w-[220px] xl:w-[270px] h-8 bg-[#121212] border border-[#262626] rounded-lg`) with clear `×` button when populated.
  - Grid / List segmented toggle (`bg-[#121212] border border-[#262626] rounded-lg p-0.5`, active segment `bg-[#262626] text-[#FAFAFA]`).
  - Sort dropdown (`ArrowUpDown` + `Date` / `Title` / `Favorites` / `Type`).
  - Filter popover (`SlidersHorizontal` + `Filter`, active filter count badge) filtering by Resource Type, Collection, and Tags.
  - Primary CTA **`+ Add Resource`**: `h-8 px-3 bg-[#FAFAFA] text-[#0A0A0A] rounded-lg text-[12.5px] font-semibold`.
  - Two minimal right utility buttons (`h-8 w-8`): Dark-theme/UI state menu + Sync/Refresh action.

### 4.3 Statistics Cards (4-Column Grid)

- Equal-width 4-up row (`grid-cols-2 lg:grid-cols-4 gap-3.5`).
- Each card (`rounded-xl border border-[#222222] bg-[#141414] px-4 py-3.5 flex items-center gap-3.5`) pairs a `40×40` tinted rounded-lg icon badge with the bold `tabular-nums` count and muted label:
  1. **Total Resources** (Blue)
  2. **Favorites** (Amber)
  3. **Collections** (Purple)
  4. **Tags Used** (Emerald)

### 4.4 Resource Cards (Grid View) & Resource Rows (List View)

- **Grid (`grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5`)**:
  - Two-zone vertical split (`rounded-xl border border-[#232323] bg-[#141414] overflow-hidden hover:border-[#363636]`):
    - **Upper Preview Band (`h-[124px] bg-[#212121] relative flex items-center justify-center`)**:
      - Centered `46×46` dark emblem tile (`rounded-[10px] bg-[#0B0B0B] border border-[#2C2C2C]`) containing brand glyph / favicon / resource-type icon (or full-bleed cover image when attached).
      - Floating top-right action cluster (`top-2.5 right-2.5 flex gap-1.5`): two `26×26` dark square buttons (`bg-[#0E0E0E]/85 border border-white/10 rounded-md`): **Favorite Heart** (`#F42C37` filled vs `#E5E5E5` outline) and **Overflow Menu** (`...`, Radix `DropdownMenu` with Open Link, View Details, Edit, Toggle Favorite, Archive/Unarchive, Move to Trash / Restore / Delete Permanently).
    - **Lower Content Body (`p-4 flex-1 flex flex-col bg-[#141414]`)**:
      - Title (`14.5px font-semibold text-[#FAFAFA] line-clamp-1`)
      - Description (`mt-1.5 text-[12.5px] text-[#8C8C8C] leading-[1.45] line-clamp-2 min-h-[2.9em]`)
      - Compact Tag Pills (`mt-auto pt-3.5 flex flex-wrap gap-1.5`)
- **List View**: Single-column stacked rows (`gap-2.5`, `rounded-xl border border-[#232323] bg-[#141414] px-4 py-3`) preserving the `40×40` preview emblem, title + domain/type, 1-line description, tags, date, heart toggle, and overflow `...` menu.

### 4.5 Interactive Modals, Drawer & Feedback States

- **Add / Edit Resource Modal** (Radix `Dialog`): Resource type selector, URL, title, description, collection selector, tag picker/creator, favorite toggle.
- **Add Collection Modal** (Radix `Dialog`): Name, icon choice, immediate sidebar update.
- **Resource Detail Drawer** (Radix `Dialog` slide-over): Full preview, URL launch button, resource type, notes/description, collections, tags, timestamps, quick actions.
- **States**:
  - **Loading**: Geometry-matched dark pulse skeletons for the 4 stat cards and 8 resource cards (`0` layout shift).
  - **Empty**: Tailored dark icon emblem + contextual copy + recovery CTA (`+ Add Resource` or `Clear filters`).
  - **Error**: Inline dark error banner/panel with explicit Retry action.
  - **Success**: Non-intrusive bottom-right dark toast (`bg-[#171717] border border-[#2A2A2A]`) with Undo support for Archive/Trash.

---

## 5. Responsive Validation Matrix

| Breakpoint  | Width Tested | Sidebar                                     | Toolbar                                            | Stats Grid | Resource Grid         |
| ----------- | ------------ | ------------------------------------------- | -------------------------------------------------- | ---------- | --------------------- |
| **Desktop** | `1440×900`   | Persistent `256px` inset rail (collapsible) | Full single-row toolbar                            | 4 columns  | 4 columns (`xl`)      |
| **Laptop**  | `1024×768`   | Persistent `240px` rail (collapsible)       | Full single-row toolbar                            | 4 columns  | 3 columns (`lg`)      |
| **Tablet**  | `768×1024`   | Off-canvas slide-over drawer (`PanelLeft`)  | Compact single/wrapped row                         | 2 columns  | 2 columns (`sm`/`md`) |
| **Mobile**  | `390×844`    | Off-canvas slide-over drawer (`PanelLeft`)  | Two-row compact toolbar (`+ Add` always prominent) | 2 columns  | 1 column              |
